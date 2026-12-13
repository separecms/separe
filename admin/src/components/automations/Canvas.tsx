// TES-281: the canvas (React Flow, @xyflow/react, MIT). Nodes and edges are derived from the definition: the trigger, a
// node per step coloured by its group, if/switch/forEach/parallel branches from then/else/cases/body/branches (parallel
// branches side by side, with "Add branch" in the node toolbar), `next` edges, and dashed
// joins where a branch flows back into the main flow. Dragging saves ui.positions; connecting edits `next` and branch
// lists. This module and the library form their own lazy chunk (the builder loads it only at canvas widths).
import '@xyflow/react/dist/style.css'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import {
  Background, BaseEdge, Controls, EdgeLabelRenderer, getSmoothStepPath, Handle, MarkerType, MiniMap, NodeToolbar, Panel, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore,
  type Connection, type Edge, type EdgeProps, type Node, type NodeChange, type NodeProps, type OnBeforeDelete,
} from '@xyflow/react'
import { AlertCircle, Columns3, CopyPlus, Eye, EyeOff, LayoutDashboard, Plus, Trash2, TriangleAlert } from 'lucide-react'
import { summarizeTrigger, type Step, type StepStatus, type StepTypeMeta, type ValidationIssue } from '@/lib/automations'
import { useTheme } from '@/components/app/theme'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useBuilder } from './context'
import {
  addBranch, autoLayout, branchesOf, connect, disconnect, duplicateStep, hasBranchList, isContainer, moveStep, NODE_H, NODE_W, outline, placeholderId, positionsFor, setPosition, successor,
  toggleDisabled, TRIGGER, type Branch,
} from './graph'
import { groupOf, stepIcon, triggerIcon } from './meta'
import { StepStatusIcon } from './RunViews'
import { RowMenu } from './StepsView'

type StepData = { step: Step; meta?: StepTypeMeta; issues: ValidationIssue[]; status?: StepStatus; branches: Branch[]; container: boolean; branchList: boolean; canWrite: boolean }
type TriggerData = { title: string; summary: string; type: string; issues: ValidationIssue[] }
type PhData = { parent: string; key: string; label: string; canWrite: boolean }
type StepNode = Node<StepData, 'step'>
type TriggerNode = Node<TriggerData, 'trigger'>
type PhNode = Node<PhData, 'ph'>
type AnyNode = StepNode | TriggerNode | PhNode
type EdgeData = { kind: 'trigger' | 'next' | 'branch' | 'join' | 'ph'; handle?: string; /** The edge after a container: the nodes of its branches, which it goes around. */ around?: string[] }

export default function Canvas() {
  return <ReactFlowProvider><Flow /></ReactFlowProvider>
}

function Flow() {
  const b = useBuilder()
  const { resolved } = useTheme()
  const rf = useReactFlow()
  const pos = useMemo(() => positionsFor(b.def, b.metas), [b.def, b.metas])

  const derived = useMemo((): { nodes: AnyNode[]; edges: Edge<EdgeData>[] } => {
    const nodes: AnyNode[] = []
    const edges: Edge<EdgeData>[] = []
    const tmeta = b.triggerTypes.find((t) => t.type === b.def.trigger.type)
    nodes.push({ id: TRIGGER, type: 'trigger', position: xy(pos[TRIGGER]), draggable: false, deletable: false, selected: b.selection.node === TRIGGER,
      ariaLabel: `Trigger: ${summarizeTrigger(b.def.trigger)}`,
      data: { title: tmeta?.title ?? b.def.trigger.type, summary: summarizeTrigger(b.def.trigger), type: b.def.trigger.type, issues: b.byNode.get(TRIGGER) ?? [] } })
    const ids = new Set(b.def.steps.map((s) => s.id))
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
    if (first) edges.push(edge(TRIGGER, 'next', first, { kind: 'trigger' }))
    for (const s of b.def.steps) {
      const meta = b.metas.get(s.type)
      const branches = branchesOf(s, meta)
      const container = isContainer(s, meta)
      nodes.push({ id: s.id, type: 'step', position: xy(pos[s.id]), selected: b.selection.node === s.id, draggable: b.canWrite, deletable: b.canWrite,
        ariaLabel: `Step ${s.title || meta?.title || s.type} (${s.id})`,
        data: { step: s, meta, issues: b.byNode.get(s.id) ?? [], status: b.testStatus.get(s.id), branches, container, branchList: hasBranchList(s, meta), canWrite: b.canWrite } })
      for (const br of branches) {
        const head = br.ids.find((x) => ids.has(x))
        if (head) edges.push(edge(s.id, br.key, head, { kind: 'branch', handle: br.key }, br.label))
        else {
          const ph = placeholderId(s.id, br.key)
          nodes.push({ id: ph, type: 'ph', position: xy(pos[ph]), draggable: false, selectable: false, deletable: false, data: { parent: s.id, key: br.key, label: br.label, canWrite: b.canWrite } })
          edges.push({ ...edge(s.id, br.key, ph, { kind: 'ph' }, br.label), deletable: false, style: { strokeDasharray: '4 4' } })
        }
      }
      const next = successor(b.def, s.id, b.metas)
      if (next.id && ids.has(next.id)) {
        // After a container the edge leaves from the bottom and goes around the branches (AfterEdge).
        const around = container ? { around: inside.get(s.id) ?? [] } : {}
        const type = container ? { type: 'after' } : {}
        if (next.join) edges.push({ ...edge(s.id, 'next', next.id, { kind: 'join', ...around }), ...type, deletable: false, style: { strokeDasharray: '5 5', opacity: 0.6 } })
        else edges.push({ ...edge(s.id, 'next', next.id, { kind: 'next', handle: 'next', ...around }, next.explicit ? 'next' : undefined), ...type })
      }
    }
    return { nodes, edges }
  }, [b.def, b.metas, b.byNode, b.testStatus, b.selection.node, b.canWrite, b.triggerTypes, pos])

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
    const removable = es.filter((e) => e.data?.kind === 'next' || e.data?.kind === 'branch')
    if (removable.length) b.edit((d) => removable.reduce((acc, e) => disconnect(acc, e.source, e.sourceHandle, e.target, b.metas), d))
    return false
  }, [b])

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
    const id = b.selection.node
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !id || id === TRIGGER || !b.canWrite) return
    e.preventDefault()
    e.stopPropagation()
    b.edit((d) => moveStep(d, id, e.key === 'ArrowUp' ? -1 : 1, b.metas))
  }

  return (
    <div className="size-full" data-testid="canvas" onKeyDownCapture={onKeyDown}>
      <ReactFlow<AnyNode, Edge<EdgeData>>
        nodes={nodes} edges={derived.edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} colorMode={resolved} fitView fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }} minZoom={0.2} maxZoom={1.75}
        onNodesChange={onNodesChange} onNodeDragStop={onNodeDragStop} onConnect={onConnect} isValidConnection={isValidConnection} onBeforeDelete={onBeforeDelete}
        onNodeClick={(_, n) => { if (n.type === 'ph') { if (b.canWrite) b.addStep({ branch: { parent: (n.data as PhData).parent, key: (n.data as PhData).key } }) } else b.select(n.id) }}
        onPaneClick={() => b.select(null)}
        nodesConnectable={b.canWrite} deleteKeyCode={b.canWrite ? ['Delete', 'Backspace'] : null} proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{ type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 } }}
        ariaLabelConfig={{ 'node.a11yDescription.default': 'Press Enter to open this step in the side panel. Alt and an arrow key moves the selected step up or down; Delete removes it.' }}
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
  )
}

/** TES-825: the mini map shows from this many steps on. */
const MINIMAP_FROM = 8
const xy = (p?: [number, number]) => ({ x: p?.[0] ?? 0, y: p?.[1] ?? 0 })
function edge(source: string, handle: string, target: string, data: EdgeData, label?: string): Edge<EdgeData> {
  return {
    id: `${source}:${handle}:${target}:${data.kind}`, source, sourceHandle: handle, target, data, label, deletable: data.kind === 'next' || data.kind === 'branch',
    labelBgPadding: [4, 2], labelBgBorderRadius: 4, labelStyle: { fontSize: 11, fontFamily: 'var(--font-mono, ui-monospace)' },
  }
}

// ---------------------------------------------------------------- nodes

function Issues({ issues }: { issues: ValidationIssue[] }) {
  if (!issues.length) return null
  const errors = issues.filter((i) => i.level === 'error').length
  return (
    <span className={cn('inline-flex items-center gap-0.5 rounded-full px-1.5 text-[10px] font-medium', errors ? 'bg-destructive/10 text-destructive' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400')}
      title={issues.map((i) => i.message).join('\n')} data-testid="node-issues">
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
        <span className="flex min-w-0 items-center gap-1.5"><span className="shrink-0 text-[10px] font-semibold tracking-wide text-primary uppercase">Trigger</span><span className="truncate text-sm font-medium" title={data.title}>{data.title}</span><Issues issues={data.issues} /></span>
        <span className="block truncate text-xs text-muted-foreground" title={data.summary} data-testid="trigger-summary">{data.summary.replace(/^When (\S)/, (_, c: string) => c.toUpperCase())}</span>
      </span>
      <Handle type="source" position={Position.Bottom} id="next" className="size-2.5! border-2! border-background! bg-primary!" />
    </div>
  )
})

const STATUS_RING: Partial<Record<StepStatus, string>> = { succeeded: 'ring-2 ring-emerald-500/60', failed: 'ring-2 ring-destructive/70', running: 'ring-2 ring-sky-500/70', skipped: 'ring-1 ring-muted-foreground/40' }

const StepNodeView = memo(function StepNodeView({ id, data, selected }: NodeProps<StepNode>) {
  const b = useBuilder()
  const { step, meta, issues, status, branches, container } = data
  const g = groupOf(meta?.group)
  const Icon = stepIcon(step.type, meta?.group)
  const errors = issues.some((i) => i.level === 'error')
  return (
    <>
      {data.canWrite && (
        <NodeToolbar isVisible={selected} position={Position.Top} className="flex gap-1 rounded-lg border bg-popover p-1 shadow-md">
          <Button size="icon-sm" variant="ghost" aria-label="Add step after" title="Add step after" onClick={() => b.addStep({ after: id })}><Plus /></Button>
          {data.branchList && <Button size="icon-sm" variant="ghost" aria-label="Add branch" title="Add a parallel branch" onClick={() => b.edit((d) => addBranch(d, id))} data-testid="canvas-add-branch"><Columns3 /></Button>}
          <Button size="icon-sm" variant="ghost" aria-label="Duplicate" title="Duplicate" onClick={() => { const r = duplicateStep(b.def, id, b.metas); b.edit(() => r.def); b.select(r.id) }}><CopyPlus /></Button>
          <Button size="icon-sm" variant="ghost" aria-label={step.disabled ? 'Enable step' : 'Disable step'} title={step.disabled ? 'Enable' : 'Disable'} onClick={() => b.edit((d) => toggleDisabled(d, id))}>{step.disabled ? <Eye /> : <EyeOff />}</Button>
          <Button size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive" aria-label="Delete step" title="Delete" onClick={() => b.removeStep(id)}><Trash2 /></Button>
          {/* TES-825: moving up, down and to another branch, which the steps tab used to offer */}
          <RowMenu step={step} first={false} last={false} />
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
          <span className="block truncate font-mono text-[11px] text-muted-foreground">{step.id} · {data.branchList ? `${branches.length} branches` : step.type}</span>
          {/* TES-774: the first problem in words on the node, not only as a count */}
          {issues[0] && <span className={cn('block truncate text-[11px]', errors ? 'text-destructive' : 'text-amber-700 dark:text-amber-400')} title={issues.map((i) => i.message).join('\n')} data-testid="node-issue">{issues[0].message}</span>}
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
const AfterEdge = memo(function AfterEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, style, label, labelStyle }: EdgeProps<Edge<EdgeData>>) {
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
    return <><BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />{label && <EdgeLabel x={lx} y={ly} label={label} style={labelStyle} />}</>
  }
  const x = Math.max(right + 32, sourceX + 2 * r, targetX + 2 * r)
  const path = [
    `M ${sourceX},${sourceY}`, `L ${sourceX},${drop - r}`, `Q ${sourceX},${drop} ${sourceX + r},${drop}`,
    `L ${x - r},${drop}`, `Q ${x},${drop} ${x},${drop + r}`,
    `L ${x},${above - r}`, `Q ${x},${above} ${x - r},${above}`,
    `L ${targetX + r},${above}`, `Q ${targetX},${above} ${targetX},${above + r}`, `L ${targetX},${targetY}`,
  ].join(' ')
  return <><BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />{label && <EdgeLabel x={x} y={(drop + above) / 2} label={label} style={labelStyle} />}</>
})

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
const EDGE_TYPES = { after: AfterEdge }
