"""Sequential plan -> partial-order task graph.

Step i must precede step j (i < j) when they interfere:
  add(i) & pre(j)   j needs something i produces
  pre(i) & del(j)   j destroys something i needs
  add(i) & del(j)   or  del(i) & add(j): the final value would change if reordered
Any order consistent with these edges reaches the same final state, so robots may run
unordered steps in parallel. Static facts (slot/bin) never interfere because no step changes them.
The edge set is then transitively reduced.
"""
from __future__ import annotations

from synergia.catalogue import Catalogue
from synergia.contracts import Task, TaskGraph
from synergia.scene import Scene

from .plan import PlanStep


def build_task_graph(steps: list[PlanStep], scene: Scene, cat: Catalogue) -> TaskGraph:
    grounded = []
    for s in steps:
        binding = dict(s.binding)
        grounded.append(cat.operators[s.operator].ground(binding))

    n = len(steps)
    before = {j: set() for j in range(n)}
    for j in range(n):
        pre_j, add_j, del_j = grounded[j]
        for i in range(j):
            pre_i, add_i, del_i = grounded[i]
            if (add_i & pre_j) or (pre_i & del_j) or (add_i & del_j) or (del_i & add_j):
                before[j].add(i)

    # transitive reduction: drop i->j if j is reachable from i through another path
    closure = {j: set() for j in range(n)}
    for j in range(n):
        for i in before[j]:
            closure[j] |= {i} | closure[i]
    reduced = {j: {i for i in before[j] if not any(i in closure[k] for k in before[j] if k != i)}
               for j in range(n)}

    # Canonical numbering: the planner's step order can vary between runs (hash randomisation
    # inside the search), so ids follow (depth in the graph, operator, args) instead.
    level = {}
    for j in range(n):
        level[j] = 1 + max((level[i] for i in reduced[j]), default=-1)
    order = sorted(range(n), key=lambda j: (level[j], steps[j].operator, steps[j].args))
    tid = {j: f"t{k + 1}" for k, j in enumerate(order)}

    tasks = []
    for j in order:
        s = steps[j]
        op = cat.operators[s.operator]
        b = dict(s.binding)
        obj = scene.objects[b[op.task["object"]]]
        kind = cat.object_kinds[obj.kind]
        tasks.append(Task(
            id=tid[j], operator=s.operator, args=s.args,
            object=obj.name, src=b[op.task["src"]], dst=b[op.task["dst"]],
            mass_kg=obj.mass_kg, grippers=kind.grippers,
            payload_kg=round(obj.mass_kg * cat.safety_factor, 3)))
    edges = tuple(sorted((tid[i], tid[j]) for j in range(n) for i in reduced[j]))
    return TaskGraph(tuple(tasks), edges)
