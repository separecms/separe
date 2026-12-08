// Icons for desk structure items: lucide names in kebab-case (a curated set, so the bundle stays small),
// plus the legacy schema icon keys from lib/icons (document, edit, home, grid, object).
import { InboxIcon, MailIcon, MailsIcon, MessageSquareIcon, MessagesSquareIcon, MessageCircleIcon, FileTextIcon, FileIcon, FilesIcon, FolderIcon, FolderOpenIcon, FoldersIcon, LibraryIcon, BookOpenIcon, NewspaperIcon, PenLineIcon, PencilIcon, NotebookPenIcon, SquarePenIcon, UserIcon, UsersIcon, ContactIcon, BuildingIcon, Building2Icon, BriefcaseIcon, SettingsIcon, Settings2Icon, SlidersHorizontalIcon, HouseIcon, GlobeIcon, LinkIcon, ExternalLinkIcon, ArrowRightLeftIcon, CornerDownRightIcon, TagIcon, TagsIcon, HashIcon, ListIcon, ListFilterIcon, ListChecksIcon, ListTodoIcon, LayersIcon, LayoutGridIcon, LayoutTemplateIcon, PanelsTopLeftIcon, ImageIcon, ImagesIcon, VideoIcon, MusicIcon, CalendarIcon, CalendarDaysIcon, ClockIcon, StarIcon, HeartIcon, BookmarkIcon, FlagIcon, BellIcon, SparklesIcon, ZapIcon, RocketIcon, ShoppingCartIcon, ShoppingBagIcon, PackageIcon, TruckIcon, CreditCardIcon, ReceiptIcon, WalletIcon, ChartBarIcon, ChartLineIcon, TrendingUpIcon, MapPinIcon, MapIcon, CompassIcon, PhoneIcon, AtSignIcon, SendIcon, ArchiveIcon, Trash2Icon, LockIcon, ShieldIcon, KeyRoundIcon, EyeIcon, EyeOffIcon, CircleCheckIcon, CircleAlertIcon, TriangleAlertIcon, CircleHelpIcon, InfoIcon, BanIcon, FilterIcon, SearchIcon, BotIcon, BrainIcon, GraduationCapIcon, GiftIcon, MegaphoneIcon, StoreIcon, TicketIcon, UtensilsIcon, CarIcon, PlaneIcon, WrenchIcon, HammerIcon, FlaskConicalIcon, GaugeIcon, RulerIcon, ClipboardListIcon, ClipboardCheckIcon, VoteIcon, ThumbsUpIcon, HandshakeIcon, AwardIcon, BadgeCheckIcon, BoxIcon, BoxesIcon, DatabaseIcon, ServerIcon, CodeIcon, TerminalIcon, PuzzleIcon, PaletteIcon, TypeIcon, QuoteIcon, LanguagesIcon, ScaleIcon, SunIcon, MoonIcon, CloudIcon, LeafIcon, PrinterIcon, HeadphonesIcon, MicIcon, CameraIcon, FilmIcon, MinusIcon, type LucideIcon } from 'lucide-react'
import { ICONS } from '@/lib/icons'

export const STRUCTURE_ICONS: Record<string, LucideIcon> = {
  'inbox': InboxIcon, 'mail': MailIcon, 'mails': MailsIcon, 'message-square': MessageSquareIcon, 'messages-square': MessagesSquareIcon, 'message-circle': MessageCircleIcon,
  'file-text': FileTextIcon, 'file': FileIcon, 'files': FilesIcon, 'folder': FolderIcon, 'folder-open': FolderOpenIcon, 'folders': FoldersIcon,
  'library': LibraryIcon, 'book-open': BookOpenIcon, 'newspaper': NewspaperIcon, 'pen-line': PenLineIcon, 'pencil': PencilIcon, 'notebook-pen': NotebookPenIcon,
  'square-pen': SquarePenIcon, 'user': UserIcon, 'users': UsersIcon, 'contact': ContactIcon, 'building': BuildingIcon, 'building-2': Building2Icon,
  'briefcase': BriefcaseIcon, 'settings': SettingsIcon, 'settings-2': Settings2Icon, 'sliders-horizontal': SlidersHorizontalIcon, 'house': HouseIcon, 'globe': GlobeIcon,
  'link': LinkIcon, 'external-link': ExternalLinkIcon, 'arrow-right-left': ArrowRightLeftIcon, 'corner-down-right': CornerDownRightIcon, 'tag': TagIcon, 'tags': TagsIcon,
  'hash': HashIcon, 'list': ListIcon, 'list-filter': ListFilterIcon, 'list-checks': ListChecksIcon, 'list-todo': ListTodoIcon, 'layers': LayersIcon,
  'layout-grid': LayoutGridIcon, 'layout-template': LayoutTemplateIcon, 'panels-top-left': PanelsTopLeftIcon, 'image': ImageIcon, 'images': ImagesIcon, 'video': VideoIcon,
  'music': MusicIcon, 'calendar': CalendarIcon, 'calendar-days': CalendarDaysIcon, 'clock': ClockIcon, 'star': StarIcon, 'heart': HeartIcon,
  'bookmark': BookmarkIcon, 'flag': FlagIcon, 'bell': BellIcon, 'sparkles': SparklesIcon, 'zap': ZapIcon, 'rocket': RocketIcon,
  'shopping-cart': ShoppingCartIcon, 'shopping-bag': ShoppingBagIcon, 'package': PackageIcon, 'truck': TruckIcon, 'credit-card': CreditCardIcon, 'receipt': ReceiptIcon,
  'wallet': WalletIcon, 'chart-bar': ChartBarIcon, 'chart-line': ChartLineIcon, 'trending-up': TrendingUpIcon, 'map-pin': MapPinIcon, 'map': MapIcon,
  'compass': CompassIcon, 'phone': PhoneIcon, 'at-sign': AtSignIcon, 'send': SendIcon, 'archive': ArchiveIcon, 'trash-2': Trash2Icon,
  'lock': LockIcon, 'shield': ShieldIcon, 'key-round': KeyRoundIcon, 'eye': EyeIcon, 'eye-off': EyeOffIcon, 'circle-check': CircleCheckIcon,
  'circle-alert': CircleAlertIcon, 'triangle-alert': TriangleAlertIcon, 'circle-help': CircleHelpIcon, 'info': InfoIcon, 'ban': BanIcon, 'filter': FilterIcon,
  'search': SearchIcon, 'bot': BotIcon, 'brain': BrainIcon, 'graduation-cap': GraduationCapIcon, 'gift': GiftIcon, 'megaphone': MegaphoneIcon,
  'store': StoreIcon, 'ticket': TicketIcon, 'utensils': UtensilsIcon, 'car': CarIcon, 'plane': PlaneIcon, 'wrench': WrenchIcon,
  'hammer': HammerIcon, 'flask-conical': FlaskConicalIcon, 'gauge': GaugeIcon, 'ruler': RulerIcon, 'clipboard-list': ClipboardListIcon, 'clipboard-check': ClipboardCheckIcon,
  'vote': VoteIcon, 'thumbs-up': ThumbsUpIcon, 'handshake': HandshakeIcon, 'award': AwardIcon, 'badge-check': BadgeCheckIcon, 'box': BoxIcon,
  'boxes': BoxesIcon, 'database': DatabaseIcon, 'server': ServerIcon, 'code': CodeIcon, 'terminal': TerminalIcon, 'puzzle': PuzzleIcon,
  'palette': PaletteIcon, 'type': TypeIcon, 'quote': QuoteIcon, 'languages': LanguagesIcon, 'scale': ScaleIcon, 'sun': SunIcon,
  'moon': MoonIcon, 'cloud': CloudIcon, 'leaf': LeafIcon, 'printer': PrinterIcon, 'headphones': HeadphonesIcon, 'mic': MicIcon,
  'camera': CameraIcon, 'film': FilmIcon, 'minus': MinusIcon,
}
export const STRUCTURE_ICON_NAMES = Object.keys(STRUCTURE_ICONS)

/** Resolve an icon name (lucide kebab-case or a legacy schema icon key). */
export function structureIcon(name: string | undefined | null, fallback: LucideIcon = FileTextIcon): LucideIcon {
  if (!name) return fallback
  return STRUCTURE_ICONS[name] ?? ICONS[name] ?? fallback
}
export { FolderIcon, FileTextIcon, SettingsIcon, ListFilterIcon, ExternalLinkIcon, PuzzleIcon }
