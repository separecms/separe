// TES-281: the canvas (React Flow, @xyflow/react, MIT). Nodes and edges are derived from the definition: the trigger, a
// node per step coloured by its group, if/switch/forEach/parallel branches from then/else/cases/body/branches (parallel
// branches side by side, with "Add branch" in the node toolbar), `next` edges, and dashed
// joins where a branch flows back into the main flow. Dragging saves ui.positions; connecting edits `next` and branch
// lists. This module and the library form their own lazy chunk (the builder loads it only at canvas widths).
// TES-774: every line is an action target, as in n8n: hover or select it for "Insert a step here" (+) and, where the
// line is a field of the definition, "Remove the connection" (graph.ts disconnect says what that changes).
import { useProject } from '@/lib/project'
import '@xyflow/react/dist/style.css'
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background, BaseEdge, Controls, EdgeLabelRenderer, EdgeToolbar, getSmoothStepPath, Handle, MarkerType, MiniMap, NodeToolbar, Panel, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore,
  type Connection, type Edge, type EdgeChange, type EdgeProps, type Node, type NodeChange, type NodeProps, type OnBeforeDelete,
} from '@xyflow/react'
import { AlertCircle, Columns3, CopyPlus, Eye, EyeOff, LayoutDashboard, Plus, Trash2, TriangleAlert, Unlink } from 'lucide-react'
import { summarizeTrigger, type Step, type StepStatus, type StepTypeMeta, type ValidationIssue } from '@/lib/automations'
import { useTheme } from '@/components/app/theme'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useBuilder } from './context'
import {
  addBranch, autoLayout, branchesOf, connect, disconnect, duplicateStep, hasBranchList, isContainer, moveStep, NODE_H, NODE_W, outline, placeholderId, placesOf, sequence, positionsFor, setPosition, successor,
  toggleDisabled, TRIGGER, type Branch, type Where,
} from './graph'
import { groupOf, stepIcon, triggerIcon } from './meta'
import { StepStatusIcon } from './RunViews'
import { RowMenu } from './StepsView'
import { stepWords } from './step-words'
import { issueText } from './SchemaForm'

type StepData = { step: Step; meta?: StepTypeMeta; issues: ValidationIssue[]; status?: StepStatus; branches: Branch[]; container: boolean; branchList: boolean; canWrite: boolean }
type TriggerData = { title: string; summary: string; type: string; issues: ValidationIssue[] }
type PhData = { parent: string; key: string; label: string; canWrite: boolean }
type StepNode = Node<StepData, 'step'>
type TriggerNode = Node<TriggerData, 'trigger'>
type PhNode = Node<PhData, 'ph'>
type AnyNode = StepNode | TriggerNode | PhNode
/** What a line offers (TES-774): where "Insert a step here" puts the step, whether it can be removed, and what it means. */
type EdgeActions = { insert: Where; removable: boolean; from: string; to: string; tip: string; removeTip?: string }
type EdgeData = { kind: 'trigger' | 'next' | 'branch' | 'join' | 'ph'; handle?: string; /** The edge after a container: the nodes of its branches, which it goes around. */ around?: string[]; actions?: EdgeActions }

export default function Canvas() {
  return <ReactFlowProvider><Flow /></ReactFlowProvider>
}

function Flow() {
  const b = useBuilder()
  const { resolved } = useTheme()
  const rf = useReactFlow()
  const schema = useProject().schema // TES-820: type titles in the trigger's summary
  const pos = useMemo(() => positionsFor(b.def, b.metas), [b.def, b.metas])

  const derived = useMemo((): { nodes: AnyNode[]; edges: Edge<EdgeData>[] } => {
    const nodes: AnyNode[] = []
    const edges: Edge<EdgeData>[] = []
    const tmeta = b.triggerTypes.find((t) => t.type === b.def.trigger.type)
    nodes.push({ id: TRIGGER, type: 'trigger', position: xy(pos[TRIGGER]), draggable: false, deletable: false, selected: b.selection.node === TRIGGER,
      ariaLabel: `Trigger: ${summarizeTrigger(b.def.trigger, undefined, schema)}`,
      data: { title: tmeta?.title ?? b.def.trigger.type, summary: summarizeTrigger(b.def.trigger, undefined, schema), type: b.def.trigger.type, issues: b.byNode.get(TRIGGER) ?? [] } })
    const ids = new Set(b.def.steps.map((s) => s.id))
    const byId = new Map(b.def.steps.map((s) => [s.id, s]))
    const name = (id: string) => `"${byId.get(id)?.title || id}"`
    const places = placesOf(b.def, b.metas)
    const tree = outline(b.def, b.metas)
    // Every node inside a container's branches (nested ones too, and empty-branch placeholders).
    const inside = new Map<string, string[]>()
    const collect = (t: (typeof tree)[number]): string[] => {
      const out: string[] = []
      for (const br of t.branches) {
        if (!br.items.length) out.push(placeholderId(t.id, br.key))
        for (const it of br.items) { out.push(it.id); out.push(...collect(it)) }
      }
      inside.set(t.id, out)
      return out
    }
    tree.forEach(collect)
    const first = tree[0]?.id
    if (first) edges.push(edge(TRIGGER, 'next', first, { kind: 'trigger', actions: {
      insert: { start: true }, removable: false, from: 'the trigger', to: name(first), tip: `The trigger starts the flow with ${name(first)}.` } }))
    for (const s of b.def.steps) {
      const meta = b.metas.get(s.type)
      const branches = branchesOf(s, meta)
      const container = isContainer(s, meta)
      nodes.push({ id: s.id, type: 'step', position: xy(pos[s.id]), selected: b.selection.node === s.id, draggable: b.canWrite, deletable: b.canWrite,
        ariaLabel: `Step ${s.title || meta?.title || s.type} (${s.id})`,
        data: { step: s, meta, issues: b.byNode.get(s.id) ?? [], status: b.testStatus.get(s.id), branches, container, branchList: hasBranchList(s, meta), canWrite: b.canWrite } })
      for (const br of branches) {
        const head = br.ids.find((x) => ids.has(x))
        if (head) edges.push(edge(s.id, br.key, head, { kind: 'branch', handle: br.key, actions: {
          insert: { branch: { parent: s.id, key: br.key }, index: 0 }, removable: false, from: name(s.id), to: name(head),
          tip: `The ${br.label} branch of ${name(s.id)} starts with ${name(head)}. To change that, drag the branch handle to another step, or move or delete ${name(head)}.` } }, br.label))
        else {
          const ph = placeholderId(s.id, br.key)
          nodes.push({ id: ph, type: 'ph', position: xy(pos[ph]), draggable: false, selectable: false, deletable: false, data: { parent: s.id, key: br.key, label: br.label, canWrite: b.canWrite } })
          edges.push({ ...edge(s.id, br.key, ph, { kind: 'ph' }, br.label), deletable: false, ariaLabel: `The ${br.label} branch of ${name(s.id)} is empty`, style: { strokeDasharray: '4 4' } })
        }
      }
      const next = successor(b.def, s.id, b.metas)
      if (next.id && ids.has(next.id)) {
        // After a container the edge leaves from the bottom and goes around the branches (AfterEdge).
        const around = container ? { around: inside.get(s.id) ?? [] } : {}
        const type = container ? { type: 'after' } : {}
        const from = name(s.id), to = name(next.id)
        if (next.join) edges.push({ ...edge(s.id, 'next', next.id, { kind: 'join', ...around, actions: {
          insert: { after: s.id }, removable: false, from, to, tip: `The branch ends after ${from}, and the flow continues with ${to}.` } }), ...type, style: { strokeDasharray: '5 5', opacity: 0.6 } })
        else {
          const where = places.get(s.id)?.parent ? 'branch' : 'flow'
          const removeTip = next.explicit
            ? `Removes the jump (next): after ${from} the flow continues with the step that follows it.`
            : `Ends the ${where} after ${from} (next: null). ${to} and the steps after it stay, and are reported as never running until you connect them again.`
          edges.push({ ...edge(s.id, 'next', next.id, { kind: 'next', handle: 'next', ...around, actions: {
            insert: { after: s.id, before: next.id }, removable: true, from, to, removeTip,
            tip: next.explicit ? `${from} jumps to ${to} (next).` : `${to} runs after ${from}.` } }, next.explicit ? 'next' : undefined), ...type })
        }
      }
    }
    return { nodes, edges }
  }, [b.def, b.metas, b.byNode, b.testStatus, b.selection.node, b.canWrite, b.triggerTypes, pos, schema])

  // React Flow owns positions while dragging; everything else comes from the definition.
  const [nodes, setNodes] = useState<AnyNode[]>(derived.nodes)
  useEffect(() => setNodes(derived.nodes), [derived.nodes])
  const onNodesChange = useCallback((changes: NodeChange<AnyNode>[]) => {
    setNodes((ns) => {
      let out = ns
      for (const c of changes) {
        if (c.type === 'position' && c.position) out = out.map((n) => (n.id === c.id ? { ...n, position: c.position!, dragging: c.dragging } : n))
        else if (c.type === 'dimensions' && c.dimensions) out = out.map((n) => (n.id === c.id ? { ...n, measured: c.dimensions } : n))
      }
      return out
    })
  }, [])

  const onNodeDragStop = useCallback((_: unknown, _node: AnyNode, dragged: AnyNode[]) => {
    const moved = new Map(dragged.map((n) => [n.id, n.position]))
    b.edit((d) => {
      let next = d
      // The first drag saves every step's position, so auto-placed neighbours stay where they are.
      for (const n of nodes) if (n.type === 'step') {
        const p = moved.get(n.id) ?? n.position
        if (moved.has(n.id) || !d.ui?.positions?.[n.id]) next = setPosition(next, n.id, [p.x, p.y])
      }
      return next
    })
  }, [b, nodes])

  const isValidConnection = useCallback((c: Connection | Edge) => !!c.target && c.target !== TRIGGER && !c.target.startsWith('+') && c.source !== c.target, [])
  const onConnect = useCallback((c: Connection) => { if (b.canWrite && c.target) b.edit((d) => connect(d, c.source, c.sourceHandle, c.target, b.metas)) }, [b])
  const onBeforeDelete: OnBeforeDelete<AnyNode, Edge<EdgeData>> = useCallback(async ({ nodes: ns, edges: es }) => {
    if (!b.canWrite) return false
    const steps = ns.filter((n) => n.type === 'step')
    if (steps.length) { for (const n of steps) b.removeStep(n.id); return false }
    const removable = es.filter((e) => e.data?.actions?.removable)
    if (removable.length) { b.edit((d) => removable.reduce((acc, e) => disconnect(acc, e.source, e.sourceHandle, e.target), d)); setSelEdge(null) }
    return false
  }, [b])

  // TES-774: the selected line (click, or Tab and Enter) and the hovered one show their actions.
  const [selEdge, setSelEdge] = useState<string | null>(null)
  const [hoverEdge, setHoverEdge] = useState<string | null>(null)
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined)
  const edgeUi = useMemo(() => ({
    active: hoverEdge,
    hold: (id: string) => { clearTimeout(leave.current); setHoverEdge(id) },
    release: () => { clearTimeout(leave.current); leave.current = setTimeout(() => setHoverEdge(null), 250) },
    done: () => { clearTimeout(leave.current); setHoverEdge(null); setSelEdge(null) },
  }), [hoverEdge])
  useEffect(() => () => clearTimeout(leave.current), [])
  const onEdgesChange = useCallback((changes: EdgeChange<Edge<EdgeData>>[]) => {
    for (const c of changes) if (c.type === 'select') {
      setSelEdge((cur) => (c.selected ? c.id : cur === c.id ? null : cur))
      if (c.selected) b.select(null) // a selected step would be deleted with the line
    }
  }, [b])
  useEffect(() => { if (b.selection.node) setSelEdge(null) }, [b.selection.node])
  const edges = useMemo(() => derived.edges.map((e) => (e.id === selEdge ? { ...e, selected: true } : e)), [derived.edges, selEdge])

  const tidy = () => {
    const auto = autoLayout(b.def, b.metas)
    b.edit((d) => d.steps.reduce((acc, s) => (auto[s.id] ? setPosition(acc, s.id, auto[s.id]) : acc), d))
    setTimeout(() => rf.fitView({ padding: 0.2, duration: 300 }), 50)
  }
  // Zoom to fit when another automation opens or the step count changes a lot (an import in the JSON tab).
  useEffect(() => { const t = setTimeout(() => rf.fitView({ padding: 0.2, maxZoom: 1.1 }), 30); return () => clearTimeout(t) }, [b.def.id, rf]) // eslint-disable-line react-hooks/exhaustive-deps
  // A new step is brought into view (it may land below the visible area).
  const [count, setCount] = useState(b.def.steps.length)
  useEffect(() => {
    if (b.def.steps.length > count && b.selection.node) {
      const id = b.selection.node
      const t = setTimeout(() => rf.fitView({ nodes: [{ id }], padding: 1.2, maxZoom: Math.max(rf.getZoom(), 0.8), duration: 300 }), 60)
      setCount(b.def.steps.length)
      return () => clearTimeout(t)
    }
    if (b.def.steps.length !== count) setCount(b.def.steps.length)
  }, [b.def.steps.length, b.selection.node]) // eslint-disable-line react-hooks/exhaustive-deps

  // TES-825: the canvas is the one step editor, so it has the keyboard moves too: Alt+↑/↓ moves the selected step
  // within its branch (Tab focuses the nodes, Enter opens one, Delete removes it).
  const onKeyDown = (e: React.KeyboardEvent) => {
    // Enter on the focused, selected line: insert a step there (the first Enter selects it).
    const focused = (e.target as Element).closest?.('.react-flow__edge')?.getAttribute('data-id')
    if (e.key === 'Enter' && focused && focused === selEdge && b.canWrite) {
      const a = derived.edges.find((x) => x.id === focused)?.data?.actions
      if (a) { e.preventDefault(); e.stopPropagation(); edgeUi.done(); b.addStep(a.insert) }
      return
    }
    const id = b.selection.node
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !id || id === TRIGGER || !b.canWrite) return
    e.preventDefault()
    e.stopPropagation()
    b.edit((d) => moveStep(d, id, e.key === 'ArrowUp' ? -1 : 1, b.metas))
  }

  return (
    <EdgeUi.Provider value={edgeUi}>
    <div className="size-full" data-testid="canvas" onKeyDownCapture={onKeyDown}>
      <ReactFlow<AnyNode, Edge<EdgeData>>
        nodes={nodes} edges={edges} onEdgesChange={onEdgesChange}
        onEdgeMouseEnter={(_, e) => { if (e.data?.actions) edgeUi.hold(e.id) }} onEdgeMouseLeave={() => edgeUi.release()} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} colorMode={resolved} fitView fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }} minZoom={0.2} maxZoom={1.75}
        onNodesChange={onNodesChange} onNodeDragStop={onNodeDragStop} onConnect={onConnect} isValidConnection={isValidConnection} onBeforeDelete={onBeforeDelete}
        onNodeClick={(_, n) => { if (n.type === 'ph') { if (b.canWrite) b.addStep({ branch: { parent: (n.data as PhData).parent, key: (n.data as PhData).key } }) } else b.select(n.id) }}
        onPaneClick={() => { b.select(null); setSelEdge(null) }}
        nodesConnectable={b.canWrite} deleteKeyCode={b.canWrite ? ['Delete', 'Backspace'] : null} proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{ type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 } }}
        ariaLabelConfig={{
          'node.a11yDescription.default': 'Press Enter to open this step in the side panel. Alt and an arrow key moves the selected step up or down; Delete removes it.',
          'edge.a11yDescription.default': 'Press Enter to select this connection, then Enter again to insert a step here, or Delete to remove it where it can be removed.',
        }}
      >
        <Background gap={20} size={1} />
        <Controls showInteractive={false} position="bottom-left" />
        {/* TES-825: a mini map only when the flow is larger than the screen usually shows */}
        {b.def.steps.length >= MINIMAP_FROM && <MiniMap pannable zoomable position="bottom-right" className="hidden! xl:block!" style={{ width: 160, height: 110 }} ariaLabel="Mini map"
          nodeColor={(n) => (n.type === 'trigger' ? 'var(--brand)' : n.type === 'ph' ? 'transparent' : 'var(--input)')} nodeBorderRadius={6} />}{/* TES-335: brand tokens, not indigo */}
        {b.canWrite && (
          <Panel position="top-left" className="flex gap-1.5">
            <Button size="sm" onClick={() => b.addStep(b.selection.node && b.selection.node !== TRIGGER ? { after: b.selection.node } : { end: true })} data-testid="canvas-add-step"><Plus />Add step</Button>
            <Button size="sm" variant="outline" className="bg-background" onClick={tidy} title="Arrange the steps automatically"><LayoutDashboard />Tidy up</Button>
          </Panel>
        )}
      </ReactFlow>
    </div>
    </EdgeUi.Provider>
  )
}

/** TES-825: the mini map shows from this many steps on. */
const MINIMAP_FROM = 8
const xy = (p?: [number, number]) => ({ x: p?.[0] ?? 0, y: p?.[1] ?? 0 })
function edge(source: string, handle: string, target: string, data: EdgeData, label?: string): Edge<EdgeData> {
  return {
    id: `${source}:${handle}:${target}:${data.kind}`, source, sourceHandle: handle, target, data, label, deletable: !!data.actions?.removable,
    ...(data.actions ? { type: 'action', ariaLabel: `Connection from ${data.actions.from} to ${data.actions.to}` } : {}),
    labelBgPadding: [4, 2], labelBgBorderRadius: 4, labelStyle: { fontSize: 11, fontFamily: 'var(--font-mono, ui-monospace)' },
  }
}

// ---------------------------------------------------------------- nodes

function Issues({ issues }: { issues: ValidationIssue[] }) {
  if (!issues.length) return null
  const errors = issues.filter((i) => i.level === 'error').length
  return (
    <span className={cn('inline-flex items-center gap-0.5 rounded-full px-1.5 text-[10px] font-medium', errors ? 'bg-destructive/10 text-destructive' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400')}
      title={issues.map(issueText).join('\n')} data-testid="node-issues">
      {errors ? <AlertCircle className="size-3" /> : <TriangleAlert className="size-3" />}{errors || issues.length}
    </span>
  )
}

const TriggerNodeView = memo(function TriggerNodeView({ data, selected }: NodeProps<TriggerNode>) {
  const Icon = triggerIcon(data.type)
  return (
    <div className={cn('flex items-center gap-2.5 rounded-xl border-2 border-primary/50 bg-card px-3 py-2.5 shadow-sm', selected && 'ring-3 ring-primary/40')} style={{ width: NODE_W, minHeight: NODE_H - 8 }} data-canvas-node="$trigger">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="size-4" /></span>
      {/* TES-350: two lines like a step (label and title, then the summary on one line with the rest in the tooltip) */}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5"><span className="shrink-0 text-[10px] font-semibold tracking-wide text-primary uppercase">When</span><span className="truncate text-sm font-medium" title={data.title}>{data.title}</span><Issues issues={data.issues} /></span>
        <span className="block truncate text-xs text-muted-foreground" title={data.summary} data-testid="trigger-summary">{data.summary.replace(/^When (\S)/, (_, c: string) => c.toUpperCase())}</span>
      </span>
      <Handle type="source" position={Position.Bottom} id="next" className="size-2.5! border-2! border-background! bg-primary!" />
    </div>
  )
})

/** The step menu of the steps outline, with Move up and Move down off at the ends of the step's sequence. */
function PlacedRowMenu({ step }: { step: Step }) {
  const b = useBuilder()
  const place = placesOf(b.def, b.metas).get(step.id)
  const seq = place ? sequence(b.def, place, b.metas) : [step.id]
  return <RowMenu step={step} first={seq[0] === step.id} last={seq[seq.length - 1] === step.id} />
}

const STATUS_RING: Partial<Record<StepStatus, string>> = { succeeded: 'ring-2 ring-emerald-500/60', failed: 'ring-2 ring-destructive/70', running: 'ring-2 ring-sky-500/70', skipped: 'ring-1 ring-muted-foreground/40' }

const StepNodeView = memo(function StepNodeView({ id, data, selected }: NodeProps<StepNode>) {
  const b = useBuilder()
  // A hovered line's actions sit where this toolbar would cover them (the line into the selected step).
  const edgeUi = useContext(EdgeUi)
  const { step, meta, issues, status, branches, container } = data
  const g = groupOf(meta?.group)
  const Icon = stepIcon(step.type, meta?.group)
  const errors = issues.some((i) => i.level === 'error')
  const schema = useProject().schema
  return (
    <>
      {data.canWrite && (
        <NodeToolbar isVisible={selected && !edgeUi.active} position={Position.Top} className="flex gap-1 rounded-lg border bg-popover p-1 shadow-md">
          <Button size="icon-sm" variant="ghost" aria-label="Add step after" title="Add step after" onClick={() => b.addStep({ after: id })}><Plus /></Button>
          {data.branchList && <Button size="icon-sm" variant="ghost" aria-label="Add branch" title="Add a parallel branch" onClick={() => b.edit((d) => addBranch(d, id))} data-testid="canvas-add-branch"><Columns3 /></Button>}
          <Button size="icon-sm" variant="ghost" aria-label="Duplicate" title="Duplicate" onClick={() => { const r = duplicateStep(b.def, id, b.metas); b.edit(() => r.def); b.select(r.id) }}><CopyPlus /></Button>
          <Button size="icon-sm" variant="ghost" aria-label={step.disabled ? 'Run this step again' : 'Skip this step in runs'} title={step.disabled ? 'Run it again' : 'Skip in runs'} onClick={() => b.edit((d) => toggleDisabled(d, id))}>{step.disabled ? <Eye /> : <EyeOff />}</Button>
          <Button size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive" aria-label="Delete step" title="Delete" onClick={() => b.removeStep(id)}><Trash2 /></Button>
          {/* TES-825: moving up, down and to another branch, which the steps tab used to offer */}
          <PlacedRowMenu step={step} />
        </NodeToolbar>
      )}
      <div data-canvas-node={id} data-step-type={step.type} data-status={status}
        className={cn('relative flex items-center gap-2.5 rounded-xl border border-l-4 bg-card px-3 py-2.5 shadow-sm transition-shadow', g.ring,
          selected && 'ring-3 ring-primary/40', !selected && status && STATUS_RING[status], errors && !selected && 'border-destructive/60', step.disabled && 'border-dashed opacity-55')}
        style={{ width: NODE_W, minHeight: NODE_H - 8 }}>
        <Handle type="target" position={Position.Top} className="size-2.5! border-2! border-background! bg-muted-foreground!" />
        <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', g.cls)}><Icon className="size-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5"><span className="truncate text-sm font-medium" title={step.title || meta?.title || step.type}>{step.title || meta?.title || step.type}</span><Issues issues={issues} /></span>
          <span className="block truncate text-xs text-muted-foreground" data-testid="node-words">{data.branchList ? `${branches.length} branches side by side` : stepWords(step, meta, schema)}</span>
          {/* TES-774: the first problem in words on the node, not only as a count */}
          {issues[0] && <span className={cn('block truncate text-[11px]', errors ? 'text-destructive' : 'text-amber-700 dark:text-amber-400')} title={issues.map(issueText).join('\n')} data-testid="node-issue">{issueText(issues[0])}</span>}
        </span>
        {status && <StepStatusIcon status={status} />}
        {container ? (
          <>
            {branches.map((br, i) => (
              <Handle key={br.key} type="source" id={br.key} position={Position.Bottom} title={br.label}
                style={{ left: `${((i + 1) / (branches.length + 1)) * 100}%` }} className="size-2.5! border-2! border-background! bg-foreground/70!" />
            ))}
            <Handle type="source" id="next" position={Position.Bottom} title="After the branches" style={{ left: 'calc(100% - 14px)' }} className="size-2.5! border-2! border-background! bg-muted-foreground!" />
          </>
        ) : <Handle type="source" id="next" position={Position.Bottom} className="size-2.5! border-2! border-background! bg-muted-foreground!" />}
      </div>
    </>
  )
})

/** The `next` edge of a container: down from its bottom-right handle, around the right side of its branches, then into
 *  the next step from above, so it never crosses the branch steps. Falls back to a plain step path when the next step
 *  is not below the container (moved by hand). */
const AfterEdge = memo(function AfterEdge({ id, source, target, sourceHandleId, selected, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, style, label, labelStyle }: EdgeProps<Edge<EdgeData>>) {
  const around = data?.around ?? []
  const right = useStore((st) => {
    let max = -Infinity
    for (const nid of around) {
      const n = st.nodeLookup.get(nid)
      if (n) max = Math.max(max, n.internals.positionAbsolute.x + (n.measured?.width ?? NODE_W))
    }
    return max
  })
  const r = 10
  const drop = sourceY + 22, above = targetY - 22
  if (above - drop < 2 * r) {
    const [path, lx, ly] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 8 })
    return <EdgeBody id={id} path={path} x={lx} y={ly} label={label} labelStyle={labelStyle} markerEnd={markerEnd} style={style} data={data} source={source} target={target} handle={sourceHandleId} selected={selected} />
  }
  const x = Math.max(right + 32, sourceX + 2 * r, targetX + 2 * r)
  const path = [
    `M ${sourceX},${sourceY}`, `L ${sourceX},${drop - r}`, `Q ${sourceX},${drop} ${sourceX + r},${drop}`,
    `L ${x - r},${drop}`, `Q ${x},${drop} ${x},${drop + r}`,
    `L ${x},${above - r}`, `Q ${x},${above} ${x - r},${above}`,
    `L ${targetX + r},${above}`, `Q ${targetX},${above} ${targetX},${above + r}`, `L ${targetX},${targetY}`,
  ].join(' ')
  return <EdgeBody id={id} path={path} x={x} y={(drop + above) / 2} label={label} labelStyle={labelStyle} markerEnd={markerEnd} style={style} data={data} source={source} target={target} handle={sourceHandleId} selected={selected} />
})

/** Any other line with actions: the usual step path. */
const ActionEdge = memo(function ActionEdge({ id, source, target, sourceHandleId, selected, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, style, label, labelStyle }: EdgeProps<Edge<EdgeData>>) {
  const [path, lx, ly] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })
  return <EdgeBody id={id} path={path} x={lx} y={ly} label={label} labelStyle={labelStyle} markerEnd={markerEnd} style={style} data={data} source={source} target={target} handle={sourceHandleId} selected={selected} />
})

/** The hovered line (with a short grace period to reach its buttons), or null. */
const EdgeUi = createContext<{ active: string | null; hold: (id: string) => void; release: () => void; done: () => void }>({ active: null, hold: () => {}, release: () => {}, done: () => {} })

/** A line, its label, its explanation (the SVG title: the browser's tooltip on the line) and, while it is hovered or
 *  selected, its actions at the middle: insert a step here, and remove the connection when it is a field of the definition. */
function EdgeBody({ id, path, x, y, label, labelStyle, markerEnd, style, data, source, target, handle, selected }: {
  id: string; path: string; x: number; y: number; label?: React.ReactNode; labelStyle?: React.CSSProperties; markerEnd?: string; style?: React.CSSProperties
  data?: EdgeData; source: string; target: string; handle?: string | null; selected?: boolean
}) {
  const b = useBuilder()
  const ui = useContext(EdgeUi)
  const a = data?.actions
  const active = !!a && b.canWrite && (!!selected || ui.active === id)
  return (
    <>
      {a && <title>{a.removable && a.removeTip ? `${a.tip} Remove: ${a.removeTip}` : a.tip}</title>}
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={selected ? { ...style, stroke: 'var(--primary)', strokeWidth: 2 } : style} />
      {label && !active && <EdgeLabel x={x} y={y} label={label} style={labelStyle} />}
      {a && (
        <EdgeToolbar edgeId={id} x={x} y={y} isVisible={active}>
          <div className="nodrag nopan flex items-center gap-0.5 rounded-md border bg-popover p-0.5 shadow-md" data-edge-actions={id}
            onMouseEnter={() => ui.hold(id)} onMouseLeave={() => ui.release()}>
            {label && <span className="px-1 font-mono text-[11px] text-muted-foreground">{label}</span>}
            <Button size="icon-sm" variant="ghost" aria-label={`Insert a step between ${a.from} and ${a.to}`} title="Insert a step here" data-testid="edge-insert"
              onClick={() => { ui.done(); b.addStep(a.insert) }}><Plus /></Button>
            {a.removable && (
              <Button size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive" aria-label={`Remove the connection from ${a.from} to ${a.to}`} title={a.removeTip} data-testid="edge-remove"
                onClick={() => { ui.done(); b.edit((d) => disconnect(d, source, handle, target)) }}><Unlink /></Button>
            )}
          </div>
        </EdgeToolbar>
      )}
    </>
  )
}

function EdgeLabel({ x, y, label, style }: { x: number; y: number; label: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <EdgeLabelRenderer>
      <div className="nodrag nopan pointer-events-none absolute rounded bg-background px-1 py-0.5 text-foreground" style={{ ...style, transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>{label}</div>
    </EdgeLabelRenderer>
  )
}

const PhNodeView = memo(function PhNodeView({ data }: NodeProps<PhNode>) {
  return (
    <div className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed bg-background/80 px-3 py-2 text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground"
      style={{ width: NODE_W * 0.75 }} data-placeholder={`${data.parent}:${data.key}`} title={data.canWrite ? `Add a step to ${data.label}` : `${data.label} is empty`}>
      <Handle type="target" position={Position.Top} isConnectable={false} className="opacity-0!" />
      {data.canWrite ? <><Plus className="size-3.5" />Add to {data.label}</> : <>{data.label}: empty</>}
    </div>
  )
})

const NODE_TYPES = { step: StepNodeView, trigger: TriggerNodeView, ph: PhNodeView }
const EDGE_TYPES = { after: AfterEdge, action: ActionEdge }
