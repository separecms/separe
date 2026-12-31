// Separe Studio shared module `@separecms/studio` for runtime-loaded plugins (see the import map in index.html).
// It lists the names of the `studio` object in admin/src/components/plugins/sdk.ts, which sdk/studio.d.ts types.
const M = globalThis.__SEPARE_STUDIO__?.studio
if (!M) throw new Error("Separe Studio shared modules are not initialised yet")
export default M
export const {
  Link, useNavigate, useSearchParams, apiVersion, defineStudioPlugin, useProject, useDocument, usePluginOptions, usePluginApi, useQuery, useMutation,
  useQueryClient, api, pluginFetch, ApiError, describeError, toast, confirmDialog, cn,
  ago, fullDate, shortDate, icons, Button, Badge, Input, Textarea, Label,
  Switch, Checkbox, Separator, Skeleton, Card, CardHeader, CardTitle, CardDescription,
  CardContent, CardFooter, Alert, AlertTitle, AlertDescription, Tooltip, TooltipTrigger, TooltipContent,
  Popover, PopoverTrigger, PopoverContent, Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
  Tabs, TabsList, TabsTrigger, TabsContent, Table, TableHeader, TableBody, TableRow,
  TableHead, TableCell, EmptyState, ErrorState, PageHeader, StatusBadge, CopyButton, CodeBlock,
  Kbd, useAssist,
  Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose,
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuCheckboxItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuGroup, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent, Progress,
  Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter, SheetClose,
  DataTable, Pagination, useTableState, pageRows,
  PrivateBadge, PrivateIcon,
  Code,
  useStructureTypes, TypeTreeList,
  useSettingsPath,
  SettingsChoices, SettingsFontPicker,
  ImagePicker, ImageLightbox, SaveBar, useUnsavedChangesGuard,
  AssetScopeChoice,
  authorsOf, authorshipField, titleFieldOf,
  StatTile, StatGrid, ChangeBadge, Sparkline, BarList,
  SortableTree,
} = M
