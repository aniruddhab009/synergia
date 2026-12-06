"""Diagrams for the dashboard: plain functions, data in, Graphviz DOT or SVG text out.

* task_dag_dot      the decomposition as a directed acyclic graph (Start -> subtasks -> Goal), with the
                    reason for every arrow and the live state of every subtask
* sequence_svg      one bidding round as a message sequence chart: who said what to whom, in order
* allocation_dot    robots on the left, subtasks on the right: every bid, the winners highlighted
Nothing here decides anything; it only draws what the planner and the robots produced.
"""
from __future__ import annotations

import html

STATE_FILL = {"waiting": "#f3f4f6", "ready": "#fff4d6", "running": "#e3eefc", "done": "#e3f4e8",
              "failed": "#fde4e4", "unassignable": "#fde4e4"}
STATE_EDGE = {"waiting": "#b8bcc4", "ready": "#d9a400", "running": "#257de0", "done": "#1e9e55",
              "failed": "#d93636", "unassignable": "#d93636"}
STATE_TEXT = {"waiting": "waiting for the arrows into it", "ready": "ready: offered to the robots",
              "running": "in progress", "done": "done", "failed": "failed", "unassignable": "no robot can do it"}


# ---------------------------------------------------------------------------------- naming
def place_name(places: dict, p: str) -> str:
    al = (places.get(p) or {}).get("aliases") or []
    return al[0] if al else p.replace("_", " ")


def obj_name(objects: dict, o: str) -> str:
    info = objects.get(o) or {}
    return info.get("label") or o.replace("_", " ")


def task_title(t: dict, objects: dict) -> str:
    return f"Move {obj_name(objects, t['object']).lower()}"


def task_route(t: dict, places: dict) -> str:
    return f"{place_name(places, t['src'])} → {place_name(places, t['dst'])}"


def plain_reason(reason: str) -> str:
    """The robot's own refusal reason, shortened for a table cell."""
    r = reason or ""
    if r.startswith("payload"):
        try:
            have = r.split()[1]
            need = r.split("required")[1].split()[0]
            return f"too heavy (needs {float(need):g} kg, I lift {float(have):g} kg)"
        except (IndexError, ValueError):
            return "too heavy for me"
    if r.startswith("gripper"):
        return "my gripper cannot hold it"
    return r.split("(")[0].strip() or "cannot"


def short_reason(reason: str) -> str:
    r = reason or ""
    return "too heavy" if r.startswith("payload") else ("wrong gripper" if r.startswith("gripper") else "cannot")


def lighten(hex_colour: str, f: float = 0.82) -> str:
    h = hex_colour.lstrip("#")
    rgb = [int(h[i:i + 2], 16) for i in (0, 2, 4)]
    return "#" + "".join(f"{round(c + (255 - c) * f):02x}" for c in rgb)


# ---------------------------------------------------------------------------------- decomposition
def edge_reason(a: dict, b: dict, places: dict, objects: dict) -> str:
    """Why subtask a must finish before b, from what they move where."""
    if a["object"] == b["object"]:
        return f"{obj_name(objects, a['object']).lower()} must reach {place_name(places, a['dst'])} first"
    if a["src"] == b["dst"]:
        return f"frees {place_name(places, a['src'])}"
    if a["dst"] == b["src"]:
        return f"{place_name(places, a['dst'])} is used by both"
    if a["dst"] == b["dst"]:
        return f"both use {place_name(places, a['dst'])}"
    return "order matters"


def waves(graph: dict) -> list[list[str]]:
    """Subtasks grouped by depth: everything in one wave may run at the same time."""
    preds: dict[str, set] = {t["id"]: set() for t in graph["tasks"]}
    for a, b in graph["edges"]:
        preds[b].add(a)
    level: dict[str, int] = {}

    def lv(t: str) -> int:
        if t not in level:
            level[t] = 1 + max((lv(p) for p in preds[t]), default=-1)
        return level[t]

    out: list[list[str]] = []
    for t in graph["tasks"]:
        k = lv(t["id"])
        while len(out) <= k:
            out.append([])
        out[k].append(t["id"])
    return out


def dag_direction(graph: dict) -> str:
    """Left-to-right for wide plans (many parallel subtasks), top-to-bottom for long chains."""
    w = waves(graph)
    return "TB" if len(w) >= 3 or len(w) > max((len(x) for x in w), default=1) else "LR"


def task_dag_dot(graph: dict, places: dict, objects: dict, status: dict, colours: dict) -> str:
    """status: task -> {"state": ..., "robot": R or None, "phase": text}; colours: robot -> hex."""
    e = html.escape
    lines = ["digraph G {", f'rankdir={dag_direction(graph)}; bgcolor="transparent"; nodesep=0.35; ranksep=0.55; pad=0.2;',
             'node [fontname="Helvetica", fontsize=11, margin="0.12,0.06"];',
             'edge [fontname="Helvetica", fontsize=9, color="#8a8f98", fontcolor="#555b63", arrowsize=0.8];',
             'start [shape=circle, style=filled, fillcolor="#ffffff", color="#8a8f98", width=0.9, fixedsize=true, '
             'label="Start\\n(objects\\nas they are)", fontsize=9];',
             'goal [shape=doublecircle, style=filled, fillcolor="#e3f4e8", color="#1e9e55", width=0.9, fixedsize=true, '
             'label="Goal\\nreached", fontsize=10];']
    has_pred = {b for _, b in graph["edges"]}
    has_succ = {a for a, _ in graph["edges"]}
    for t in graph["tasks"]:
        s = status.get(t["id"], {"state": "waiting"})
        state = s.get("state", "waiting")
        who = s.get("robot")
        if state == "running" and who:
            line = f"▶ {who} working" + (f": {s.get('phase')}" if s.get("phase") else "")
        elif state == "done" and who:
            line = f"✔ done by {who}"
        elif state == "failed":
            line = f"✖ failed ({who})" if who else "✖ failed"
        else:
            line = STATE_TEXT[state]
        who_col = colours.get(who, "#333333") if who else STATE_EDGE[state]
        label = (f'<<table border="0" cellborder="0" cellspacing="0" cellpadding="2">'
                 f'<tr><td align="left"><b>{e(t["id"])} · {e(task_title(t, objects))}</b></td></tr>'
                 f'<tr><td align="left">{e(task_route(t, places))}</td></tr>'
                 f'<tr><td align="left"><font point-size="9" color="#5b6068">{t["mass_kg"]:g} kg · needs ≥ '
                 f'{t["payload_kg"]:g} kg lift · {e("/".join(t["grippers"]))} grip</font></td></tr>'
                 f'<tr><td align="left"><font point-size="10" color="{who_col}"><b>{e(line)}</b></font></td></tr>'
                 f'</table>>')
        pen = 2.2 if state in ("running", "ready") else 1.2
        lines.append(f'"{t["id"]}" [shape=box, style="rounded,filled", fillcolor="{STATE_FILL[state]}", '
                     f'color="{STATE_EDGE[state] if not (state == "running" and who) else colours.get(who, "#257de0")}", '
                     f'penwidth={pen}, label={label}];')
        if t["id"] not in has_pred:
            lines.append(f'start -> "{t["id"]}" [style=dashed, color="#b8bcc4"];')
        if t["id"] not in has_succ:
            lines.append(f'"{t["id"]}" -> goal [style=dashed, color="#b8bcc4"];')
    tasks = {t["id"]: t for t in graph["tasks"]}
    for a, b in graph["edges"]:
        why = edge_reason(tasks[a], tasks[b], places, objects)
        lines.append(f'"{a}" -> "{b}" [label="{e(why)}", color="#4a4f57", penwidth=1.6];')
    if not graph["tasks"]:
        lines.append("start -> goal;")
    lines.append("}")
    return "\n".join(lines)


# ---------------------------------------------------------------------------------- bidding
def _txt(x, y, s, size=12, weight="normal", fill="#1f2328", anchor="start") -> str:
    return (f'<text x="{x}" y="{y}" font-size="{size}" font-weight="{weight}" fill="{fill}" '
            f'text-anchor="{anchor}" font-family="Helvetica, Arial, sans-serif">{html.escape(str(s))}</text>')


def sequence_svg(participants: list[str], team: dict, colours: dict, request: dict | None,
                 bids: dict[str, list[dict]], endorse: dict[str, str], commit: dict | None) -> str:
    """A message sequence chart of one round. Every message is a broadcast: a dot on the sender's
    lifeline and arrows to every other robot."""
    P = sorted(participants) or sorted(team)
    lane_w = 150 if len(P) <= 3 else 124
    left, top, row, line_h, text_w = 128, 84, 44, 19, 66        # text_w: characters per text line
    xs = {r: left + i * lane_w for i, r in enumerate(P)}
    x_text = left + (len(P) - 1) * lane_w + 46
    rows: list[tuple[str, str | None, list[tuple[str, str]]]] = []      # (stage, sender, [(text, colour)])
    if request:
        rows.append(("① propose", request["sender"],
                     [("REQUEST ", "#1f2328"),
                      (f"idle robots {', '.join(request.get('participants', []))}; "
                       f"ready subtasks {', '.join(request.get('ready', []))}. Shall we bid?", "#3d434b")]))
    for r in sorted(bids):
        parts = []
        for b in bids[r]:
            parts.append(f"{b['task']} {b['energy_mJ'] / 1000:.1f} J" if b.get("feasible")
                         else f"{b['task']} ✗ {short_reason(b.get('reason', ''))}")
        rows.append(("② bid" if not any(s == "② bid" for s, _, _ in rows) else "", r,
                     [("BID ", "#1f2328"), (" · ".join(parts), "#3d434b")]))
    first_end = True
    for r in sorted(endorse):
        rows.append(("③ agree" if first_end else "", r,
                     [("ENDORSE ", "#1f2328"), (f"I computed the best assignment myself; its fingerprint is {endorse[r][:8]}",
                                                "#3d434b")]))
        first_end = False
    if commit:
        award = commit.get("award") or {}
        rows.append(("④ commit", None,
                     [("COMMIT ", "#1e7a45"),
                      (f"all {len(commit.get('participants', P))} signed the same fingerprint → each robot writes "
                       f"block #{commit.get('index', '?')} in its own ledger. "
                       f"{', '.join(f'{t}→{x}' for t, x in award.items()) or 'nothing assigned'}", "#1e7a45")]))
    def wrap(text: str, first: int) -> list[str]:
        out_, cur, lim = [], "", first
        for w_ in text.split(" "):
            if cur and len(cur) + 1 + len(w_) > lim:
                out_.append(cur)
                cur, lim = w_, text_w
            else:
                cur = f"{cur} {w_}".strip()
        return out_ + ([cur] if cur else [])

    laid = []                                    # (stage, sender, keyword, colour, lines, y)
    y = top + 14
    for stage, sender, parts in rows:
        (kw, kc), (body, bc) = parts[0], parts[1]
        lines_ = wrap(body, text_w - len(kw) - (10 if sender else 0))
        laid.append((stage, sender, kw, kc, lines_, bc, y))
        y += row + line_h * (len(lines_) - 1)
    height = y + 4
    width = x_text + int(text_w * 8.4) + 20
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" '
           f'height="{height}">',
           "<defs>" + "".join(f'<marker id="ah{colours.get(r, "#666666").lstrip("#")}" viewBox="0 0 10 10" refX="9" '
                              f'refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" '
                              f'fill="{colours.get(r, "#666666")}"/></marker>' for r in P) + "</defs>"]
    for r in P:
        x, col = xs[r], colours.get(r, "#666666")
        role = (team.get(r, {}).get("role") or team.get(r, {}).get("model") or "").replace(" robot", "")
        out.append(f'<rect x="{x - 66}" y="4" width="132" height="62" rx="8" fill="{lighten(col)}" stroke="{col}" '
                   f'stroke-width="1.6"/>')
        out.append(_txt(x, 25, r, 16, "bold", col, "middle"))
        words, l1, l2 = role.split(), "", ""
        for w_ in words:
            if len(l1) + len(w_) < 17 and not l2:
                l1 = f"{l1} {w_}".strip()
            else:
                l2 = f"{l2} {w_}".strip()
        out.append(_txt(x, 43, l1, 11, "normal", "#3d434b", "middle"))
        out.append(_txt(x, 57, l2[:20], 11, "normal", "#3d434b", "middle"))
        out.append(f'<line x1="{x}" y1="66" x2="{x}" y2="{height - 8}" stroke="{col}" stroke-opacity="0.45" '
                   f'stroke-dasharray="4 4"/>')
    for i, (stage, sender, kw, kc, body_lines, bc, y) in enumerate(laid):
        if stage:
            out.append(_txt(8, y + 5, stage, 14, "bold", "#5b6068"))
            if i:
                out.append(f'<line x1="6" y1="{y - 22}" x2="{width - 6}" y2="{y - 22}" stroke="#e4e6ea"/>')
        if sender is None:                       # commit: a ledger block appears on every lifeline
            for r in P:
                out.append(f'<rect x="{xs[r] - 11}" y="{y - 11}" width="22" height="22" rx="4" fill="#e3f4e8" '
                           f'stroke="#1e9e55" stroke-width="1.8"/>')
                out.append(_txt(xs[r], y + 5, "✓", 14, "bold", "#1e9e55", "middle"))
        else:
            col = colours.get(sender, "#666666")
            xsnd = xs.get(sender, left)
            for r in P:
                if r == sender:
                    continue
                out.append(f'<line x1="{xsnd}" y1="{y}" x2="{xs[r] + (-8 if xs[r] > xsnd else 8)}" y2="{y}" '
                           f'stroke="{col}" stroke-width="2.2" marker-end="url(#ah{col.lstrip("#")})"/>')
            out.append(f'<circle cx="{xsnd}" cy="{y}" r="7.5" fill="{col}" stroke="#ffffff" stroke-width="1.8"/>')
        tx = x_text
        line = [f'<text x="{tx}" y="{y + 5}" font-size="15" font-family="Helvetica, Arial, sans-serif" '
                f'xml:space="preserve">']
        if sender:
            line.append(f'<tspan font-weight="bold" fill="{colours.get(sender, "#333")}">{html.escape(sender)} → all  </tspan>')
        line.append(f'<tspan fill="{kc}" font-weight="bold">{html.escape(kw)}</tspan>')
        for k, bl in enumerate(body_lines):
            if k == 0:
                line.append(f'<tspan fill="{bc}">{html.escape(bl)}</tspan>')
            else:
                line.append(f'<tspan x="{tx + 14}" dy="{line_h}" fill="{bc}">{html.escape(bl)}</tspan>')
        line.append("</text>")
        out.append("".join(line))
    out.append("</svg>")
    return "".join(out)


# ---------------------------------------------------------------------------------- allocation
def allocation_dot(bids: list[dict], award: dict, tasks: dict, team: dict, colours: dict, places: dict,
                   objects: dict) -> str:
    e = html.escape
    lines = ["digraph A {", 'rankdir=LR; bgcolor="transparent"; nodesep=0.35; ranksep=2.2; pad=0.2; newrank=true;',
             'node [fontname="Helvetica", fontsize=11]; edge [fontname="Helvetica", fontsize=9, arrowhead=none];']
    robots = sorted({b["robot"] for b in bids})
    tids = sorted({b["task"] for b in bids}, key=lambda t: (len(t), t))
    lines.append("subgraph cluster_r { style=invis; rank=same;")
    for r in robots:
        info, col = team.get(r, {}), colours.get(r, "#666666")
        label = (f'<<b>{e(r)}</b> · {e(info.get("role") or "")}<br/>'
                 f'<font point-size="9" color="#5b6068">{e(info.get("arm") or "")} · rated {info.get("payload_kg", "?")} kg</font>>')
        lines.append(f'"r_{r}" [shape=box, style="rounded,filled", fillcolor="{lighten(col)}", color="{col}", '
                     f'penwidth=1.8, margin="0.3,0.12", label={label}];')
    for a, b in zip(robots, robots[1:]):
        lines.append(f'"r_{a}" -> "r_{b}" [style=invis];')       # keeps R1..Rn in order
    lines.append("}")
    lines.append("subgraph cluster_t { style=invis; rank=same;")
    for t in tids:
        td = tasks.get(t)
        sub = f'<br/><font point-size="9">{e(task_route(td, places))}</font>' if td else ""
        name = e(task_title(td, objects)) if td else ""
        won = t in award
        lines.append(f'"t_{t}" [shape=box, style="rounded,filled", fillcolor="{"#ffffff" if won else "#f3f4f6"}", '
                     f'color="{colours.get(award[t], "#999") if won else "#b8bcc4"}", penwidth={2 if won else 1}, '
                     f'margin="0.3,0.12", label=<<b>{e(t)}</b> · {name}{sub}>];')
    for a, b in zip(tids, tids[1:]):
        lines.append(f'"t_{a}" -> "t_{b}" [style=invis];')
    lines.append("}")
    for b in sorted(bids, key=lambda x: (x["robot"], x["task"])):
        r, t = b["robot"], b["task"]
        if b.get("feasible"):
            if award.get(t) == r:
                c = colours.get(r, "#257de0")
                lines.append(f'"r_{r}" -> "t_{t}" [color="{c}", penwidth=3.2, fontcolor="{c}", '
                             f'label=<<b>✓ {b["energy_mJ"] / 1000:.1f} J</b>>];')
            else:
                lines.append(f'"r_{r}" -> "t_{t}" [color="#c3c7ce", penwidth=1.1, fontcolor="#7a808a", '
                             f'label="{b["energy_mJ"] / 1000:.1f} J"];')
    lines.append("}")
    return "\n".join(lines)
