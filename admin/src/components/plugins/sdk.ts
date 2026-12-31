// `@separecms/studio`: the API runtime-loaded Studio plugins import (through the import map in index.html and the
// shims in public/plugin-shims/). `satisfies typeof StudioApi` checks the object below against
// sdk/studio.d.ts, the contract plugins are typed with: a missing, extra or different export fails the typecheck.
// public/plugin-shims/studio.js re-exports the same names (test/example-plugins.test.ts).
import * as React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import * as ReactDOM from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Link, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { icons } from './icons'
import { api, ApiError, describeError, type ApiOptions } from '@/lib/api'
import { useProject } from '@/lib/project'
import { useForm } from '@/fields/context'
import { PrivateBadge, PrivateIcon } from '@/components/app/Private'
import { cn } from '@/lib/utils'
import { authorsOf, authorshipField } from '@/lib/byline' // TES-688: the server's own reading of authorship (src/schema/byline.ts)
import { titleFieldOf } from '@/lib/title-field' // the server's own rule for a type's title field (src/schema/title.ts)
import { ago, fullDate, shortDate } from '@/lib/time'
import { confirmDialog } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog' // 0.30
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu' // 0.30
import { Progress } from '@/components/ui/progress' // 0.30
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet' // 0.32
import { DataTable, Pagination, useTableState, pageRows } from '@/components/app/data-table' // 0.32
import { TypeTreeList, useStructureTypes } from '@/components/structure/TypeTreeList'
import { SortableTree } from '@/components/tree/SortableTree' // TES-727: nested items dragged between levels
import { SettingsChoices, SettingsFontPicker } from './settings-widgets' // 2026-11-17: the settings form's pickers
import { ImagePicker } from '@/components/media/ImagePicker'
import { ImageLightbox } from '@/components/media/ImageLightbox'
import { SaveBar } from '@/components/app/SaveBar'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { ScopeChoice } from '@/components/media/dialogs' // TES-547
import { Code, CodeBlock, CopyButton, EmptyState, ErrorState, Kbd, PageHeader, StatusBadge } from '@/components/app/common'
import { usePluginsContext } from './context'
import { BarList, ChangeBadge, Sparkline, StatGrid, StatTile } from '@/components/dashboard/stats' // TES-817
import { useAssistRunner } from '@/components/agent/AgentAssist' // 0.20 (TES-328)
import type * as StudioApi from '@separecms/studio'
import type { AssistItem, StudioPluginDefinition } from '@separecms/studio'

export { icons }

export function defineStudioPlugin(def: StudioPluginDefinition): StudioPluginDefinition {
  if (!def || typeof def.name !== 'string') throw new TypeError('defineStudioPlugin needs { name }')
  return { apiVersion: 1, ...def }
}

/** The document being edited (inside field inputs, document panels and actions), or null elsewhere. */
export function useDocument() {
  const f = useForm()
  if (!f) return null
  return { document: f.doc, typeDef: f.typeDef, locale: f.locale, locales: f.locales, defaultLocale: f.defaultLocale, readOnly: f.readOnly, savedAt: f.savedAt ?? null, issues: f.issueMap }
}

/**
 * 0.20 (TES-328): inside the editor (panels, field inputs), run an assist item with the Studio's review dialog: pending
 * edits are saved, the proposal is shown as a diff, accept writes the draft and reloads. Null outside the editor or
 * when the person cannot write the document.
 */
export function useAssist(): { run(item: AssistItem): void } | null {
  return useAssistRunner()
}

/** Effective options of a plugin in the current project (secrets are masked). */
export function usePluginOptions<T = Record<string, unknown>>(name: string): T {
  const { server } = usePluginsContext()
  return (server.find((s) => s.name === name)?.options ?? {}) as T
}

/**
 * 2026-11-17: the path of a plugin's settings screen in this project (Settings › Modules & plugins › <plugin>[/<page>]),
 * or null when the plugin is off here, has no project settings, or the person may not see settings. Use it for a
 * "Settings" link from a tool or panel.
 */
export function useSettingsPath(name: string, page?: string): string | null {
  const p = useProject()
  const { server } = usePluginsContext()
  const s = server.find((x) => x.name === name)
  const pages = (s?.settings ?? []).filter((x) => x.scope === 'project')
  if (!s?.enabled || s.instanceEnabled === false || !pages.length) return null
  const id = page && pages.some((x) => x.id === page) && pages[0].id !== page ? page : undefined
  return p.to('settings', 'plugin-settings', name, ...(id ? [id] : []))
}

/** Request a plugin route; `path` is relative to /plugins/<name>. Cookies and the CSRF header are added for you. */
export function pluginFetch<T = any>(name: string, path: string, opts: ApiOptions = {}): Promise<T> {
  return api<T>(`/plugins/${encodeURIComponent(name)}${path.startsWith('/') ? path : '/' + path}`, opts)
}

/** Helpers for the conventional `/plugins/<name>/<projectId>/…` routes of the current project. */
export function usePluginApi(name: string) {
  const { pid, ds } = useProject()
  return React.useMemo(() => {
    const base = `/${encodeURIComponent(pid)}`
    const withDs = (opts: ApiOptions = {}) => ({ ...opts, query: { dataset: ds, ...(opts.query ?? {}) } })
    return {
      get: <T = any>(path: string, opts?: ApiOptions) => pluginFetch<T>(name, base + path, withDs({ ...opts, method: 'GET' })),
      post: <T = any>(path: string, body?: unknown, opts?: ApiOptions) => pluginFetch<T>(name, base + path, withDs({ ...opts, method: 'POST', body: body ?? {} })),
      put: <T = any>(path: string, body?: unknown, opts?: ApiOptions) => pluginFetch<T>(name, base + path, withDs({ ...opts, method: 'PUT', body: body ?? {} })),
      del: <T = any>(path: string, opts?: ApiOptions) => pluginFetch<T>(name, base + path, withDs({ ...opts, method: 'DELETE' })),
    }
  }, [name, pid, ds])
}

export const studio = {
  apiVersion: 1,
  defineStudioPlugin,
  // hooks
  useProject, useDocument, usePluginOptions, usePluginApi, useQuery, useMutation, useQueryClient, useAssist,
  // 2026-11-17: the plugin's settings screen in this project
  useSettingsPath,
  // navigation inside the Studio (paths from useProject().to(...)); 0.32: useSearchParams (state in the URL)
  Link, useNavigate, useSearchParams,
  // data
  api, pluginFetch, ApiError, describeError,
  // feedback & utilities
  toast, confirmDialog, cn: cn as typeof StudioApi.cn, ago, fullDate, shortDate, icons,
  // UI primitives (shadcn/ui, same styling as the Studio)
  Button, Badge, Input, Textarea, Label, Switch, Checkbox, Separator, Skeleton,
  Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter,
  Alert, AlertTitle, AlertDescription, Tooltip, TooltipTrigger, TooltipContent, Popover, PopoverTrigger, PopoverContent,
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem, Tabs, TabsList, TabsTrigger, TabsContent,
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell,
  EmptyState, ErrorState, PageHeader, StatusBadge, CopyButton, CodeBlock, Kbd,
  // 0.30: dialogs, menus and progress
  Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose,
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuCheckboxItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuGroup, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent, Progress,
  // 0.32: side sheets and the Studio's paged table (admin/src/components/app/data-table/index.ts)
  Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter, SheetClose,
  DataTable: DataTable as typeof StudioApi.DataTable, Pagination, useTableState, pageRows,
  // 0.54: the lock of private document types (admin/src/components/app/Private.tsx)
  PrivateBadge, PrivateIcon,
  // 0.54 (Schema screen): inline highlighted code; CodeBlock highlights with `lang` (admin/src/components/app/common.tsx)
  Code,
  // Document types grouped by the Content structure (admin/src/components/structure/TypeTreeList.tsx)
  useStructureTypes, TypeTreeList,
  // 2026-11-17: the pickers of plugin settings screens (admin/src/components/plugins/settings-widgets.tsx), for field components
  SettingsChoices, SettingsFontPicker,
  // The media library's picker as a settings control, pictures in a large dialog, the Save row of a form, and the question before unsaved changes are lost
  ImagePicker, ImageLightbox, SaveBar, useUnsavedChangesGuard,
  // TES-547: which documents a new version of a file updates (the replace scope; admin/src/components/media/dialogs.tsx)
  AssetScopeChoice: ScopeChoice,
  // TES-688: who wrote a document, read like the server reads it (ctx.schema.authorsOf): a plugin checks the live document
  authorsOf: authorsOf as typeof StudioApi.authorsOf, authorshipField: authorshipField as typeof StudioApi.authorshipField, titleFieldOf: titleFieldOf as typeof StudioApi.titleFieldOf,
  // TES-817: the dashboard's figures (admin/src/components/dashboard/stats.tsx), for plugin widgets
  StatTile, StatGrid, ChangeBadge, Sparkline, BarList,
  // TES-727: a tree of nested items with drag between levels and keyboard moves (admin/src/components/tree/SortableTree.tsx)
  SortableTree,
} satisfies typeof StudioApi

declare global {
  // eslint-disable-next-line no-var
  var __SEPARE_STUDIO__: { react: typeof React; jsxRuntime: typeof jsxRuntime; reactDom: typeof ReactDOM; studio: typeof studio } | undefined
}

/** Publish the shared modules for the import-map shims. Idempotent. */
export function installStudioGlobals() {
  if (!globalThis.__SEPARE_STUDIO__) globalThis.__SEPARE_STUDIO__ = { react: React, jsxRuntime, reactDom: ReactDOM, studio }
}
