"""Persistent structured event store + live pub/sub + pause/cancel/steer control for XForge Agent Runtime."""
from __future__ import annotations

import json
import queue
import threading
from typing import Any

from .db import get_conn, utc_now


class _RunControl:
    def __init__(self) -> None:
        self.pause_event = threading.Event()
        self.cancel_event = threading.Event()
        self.steer_queue: queue.Queue[str] = queue.Queue()


_LOCK = threading.Lock()
_SUBSCRIBERS: dict[str, list[queue.Queue[dict[str, Any]]]] = {}
_CONTROLS: dict[str, _RunControl] = {}


def register_run_control(run_id: str) -> _RunControl:
    with _LOCK:
        ctrl = _RunControl()
        _CONTROLS[run_id] = ctrl
        return ctrl


def unregister_run_control(run_id: str) -> None:
    with _LOCK:
        _CONTROLS.pop(run_id, None)


def is_run_active(run_id: str) -> bool:
    with _LOCK:
        return run_id in _CONTROLS


def pause_agent_run(run_id: str, task_id: str = "") -> bool:
    with _LOCK:
        ctrl = _CONTROLS.get(run_id)
    if ctrl:
        ctrl.pause_event.set()
        emit_event(
            run_id,
            task_id,
            0,
            "status",
            "收到人工暂停指令，正在保存完整对话检查点（可随时输入新指令从中断处继续）…",
            {"pausing": True},
        )
        return True
    return False


def cancel_agent_run(run_id: str, task_id: str = "") -> bool:
    with _LOCK:
        ctrl = _CONTROLS.get(run_id)
    if ctrl:
        ctrl.cancel_event.set()
        emit_event(run_id, task_id, 0, "status", "收到人工中止指令，正在安全停止 Agent…", {"cancelled": True})
        return True
    return False


def steer_agent_run(run_id: str, message: str, task_id: str = "") -> bool:
    text = (message or "").strip()
    if not text:
        return False
    with _LOCK:
        ctrl = _CONTROLS.get(run_id)
    if not ctrl:
        return False
    ctrl.steer_queue.put(text)
    emit_event(run_id, task_id, 0, "user_steer", "人工实时纠偏指令", {"message": text})
    return True


def pop_steer_messages(ctrl: _RunControl) -> list[str]:
    msgs: list[str] = []
    while True:
        try:
            msgs.append(ctrl.steer_queue.get_nowait())
        except queue.Empty:
            break
    return msgs


def emit_event(
    run_id: str,
    task_id: str,
    step_no: int,
    event_type: str,
    title: str,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    now = utc_now()
    payload_obj = payload or {}
    payload_str = json.dumps(payload_obj, ensure_ascii=False)
    conn = get_conn()
    try:
        cur = conn.execute(
            """
            INSERT INTO agent_events (run_id, task_id, step_no, event_type, title, payload_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (run_id, task_id or "", int(step_no), event_type, title or "", payload_str, now),
        )
        ev_id = int(cur.lastrowid or 0)
        conn.commit()
    finally:
        conn.close()

    event = {
        "id": ev_id,
        "run_id": run_id,
        "task_id": task_id or "",
        "step_no": int(step_no),
        "event_type": event_type,
        "title": title or "",
        "payload": payload_obj,
        "created_at": now,
    }
    with _LOCK:
        subs = list(_SUBSCRIBERS.get(run_id, []))
    for q in subs:
        try:
            q.put_nowait(event)
        except queue.Full:
            pass
    return event


def list_events(run_id: str, after_id: int = 0, limit: int = 800) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT id, run_id, task_id, step_no, event_type, title, payload_json, created_at
            FROM agent_events
            WHERE run_id = ? AND id > ?
            ORDER BY id ASC
            LIMIT ?
            """,
            (run_id, int(after_id), int(limit)),
        ).fetchall()
    finally:
        conn.close()
    out: list[dict[str, Any]] = []
    for r in rows:
        try:
            p = json.loads(r["payload_json"] or "{}")
        except Exception:
            p = {}
        out.append(
            {
                "id": r["id"],
                "run_id": r["run_id"],
                "task_id": r["task_id"],
                "step_no": r["step_no"],
                "event_type": r["event_type"],
                "title": r["title"],
                "payload": p,
                "created_at": r["created_at"],
            }
        )
    return out


def subscribe(run_id: str) -> queue.Queue[dict[str, Any]]:
    q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=800)
    with _LOCK:
        _SUBSCRIBERS.setdefault(run_id, []).append(q)
    return q


def unsubscribe(run_id: str, q: queue.Queue[dict[str, Any]]) -> None:
    with _LOCK:
        arr = _SUBSCRIBERS.get(run_id)
        if arr and q in arr:
            arr.remove(q)
            if not arr:
                _SUBSCRIBERS.pop(run_id, None)
