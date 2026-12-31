// TES-1012: what the list of MCP servers and the page of one share: the query, the switch and delete, the state's chip; and the form's
// parts that its sections share.
import type { ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { mcpServerKeys, mcpServersApi, type McpServer, type ServerDraft, type ServersView } from '@/lib/mcp-servers'
import { toastError } from '@/lib/toast'
import { Label } from '@/components/ui/label'
import { StatusChip, type StatusInfo } from '@/components/app/ToneBadge'
import { confirmDialog } from '@/components/app/confirm'

/** The servers of the project: one query for the list and for a server's page. */
export function useMcpServers() {
  const p = useProject()
  return useQuery({ queryKey: mcpServerKeys.list(p.pid), queryFn: () => mcpServersApi(p.papi).list() })
}

/** Puts a changed server into the list both screens read; null: it is gone. */
export function useStoreServer() {
  const p = useProject(), qc = useQueryClient()
  return (id: string, s: McpServer | null) => {
    qc.setQueryData<ServersView>(mcpServerKeys.list(p.pid), (v) => v && { ...v, servers: s ? (v.servers.some((x) => x.id === id) ? v.servers.map((x) => (x.id === id ? s : x)) : [...v.servers, s]) : v.servers.filter((x) => x.id !== id) })
  }
}

/** On and off, at once; and delete, after a question. */
export function useServerActions() {
  const p = useProject(), store = useStoreServer(), api = mcpServersApi(p.papi)
  const toggle = useMutation({
    mutationFn: (s: McpServer) => api.update(s.id, { enabled: !s.enabled }),
    onSuccess: (s) => { store(s.id, s); toast.success(s.enabled ? `${s.title} is on` : `${s.title} is off`) }, onError: toastError,
  })
  const remove = (s: McpServer): Promise<boolean> => confirmDialog({
    title: `Delete “${s.title}”?`, confirmLabel: 'Delete server', destructive: true, confirmTestId: 'mcp-server-delete-confirm',
    description: 'Its address stops answering at once, and its tokens and connections are deleted. This cannot be undone. To stop it for a while, turn it off instead.',
    run: async () => { await api.remove(s.id); store(s.id, null); toast.success(`${s.title} deleted`) },
  })
  return { toggle, remove }
}

const STATE: Record<McpServer['state'], StatusInfo> = { on: { label: 'On', tone: 'ok' }, off: { label: 'Off', tone: 'plain' }, stopped: { label: 'Stopped', tone: 'warn' } }
export const ServerState = ({ state }: { state: McpServer['state'] }) => <StatusChip status={state} map={STATE} data-testid="mcp-server-state" />

/** What a section of the form gets. */
export interface SectionProps {
  d: ServerDraft; set: (patch: Partial<ServerDraft>) => void; view: ServersView
  /** What is wrong at a field, in words. */ err: (field: string) => string | undefined
  id: (field: string) => string; disabled: boolean
}

/** A label over its control, with the error or the hint under it. */
export function Field({ id, label, error, hint, children }: { id: string; label: string; error?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      <FieldNote error={error} hint={hint} />
    </div>
  )
}
export function FieldNote({ error, hint }: { error?: string; hint?: ReactNode }) {
  return error ? <p className="text-xs text-destructive" role="alert">{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null
}
