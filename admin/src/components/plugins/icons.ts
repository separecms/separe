// Icons Studio plugins can use by name (`icon: 'Rocket'`) or as components (`icons.Rocket`). A curated set keeps the bundle small.
import {
  AlertTriangle, ArrowRight, Check, CheckCircle2, ChevronDown, ChevronRight, Clock, Code, Copy, ExternalLink, Eye, FileText, Gauge, Globe, Image, Info,
  History, Link, Loader2, Megaphone, TrendingUp, TrendingDown, MinusCircle, Palette, ArrowUp, ArrowDown, GripVertical, Pin, PinOff, EyeOff, Ellipsis, Building, Mail, Scale, Type, Server, Lock, Pencil, RotateCcw, BookOpen, Play, Plus, Puzzle, Quote, RefreshCw, Rocket, Search, Send, Settings, Sparkles, SquarePlay, Star, Table, Tag, Trash2, Upload, Video, WandSparkles, X, XCircle, Zap,
  Menu, ListTree, IndentIncrease, IndentDecrease, PanelTop, Maximize2, Download, ImageOff,
} from 'lucide-react'

export const icons = {
  AlertTriangle, ArrowRight, Check, CheckCircle2, ChevronDown, ChevronRight, Clock, Copy, ExternalLink, Eye, FileText, Gauge, Globe, Image, Info,
  Link, Loader2, Palette, Pencil, Play, Plus, Puzzle, RefreshCw, Rocket, Search, Send, Settings, Sparkles, Star, Tag, Trash2, Upload, Wand: WandSparkles, X, XCircle, Zap, // 0.20: Wand (assist actions)
  Code, Megaphone, Quote, Table, Video, Youtube: SquarePlay, // 0.28: Portable Text blocks (lucide has no brand icons; Youtube is a play button)
  History, MinusCircle, // 0.32: deploy history (skipped)
  ArrowUp, ArrowDown, GripVertical, Pin, PinOff, EyeOff, MoreHorizontal: Ellipsis, Building2: Building, Mail, Scale, Type, Server, // 0.33: the llms.txt editor
  Lock, // 0.44: values the code owns (Share images)
  TrendingUp, TrendingDown, // 0.44: SEO insights
  RotateCcw, BookOpen, // 0.50: reset to default, a link to the guide (Share images)
  Menu, ListTree, IndentIncrease, IndentDecrease, PanelTop, // TES-727: navigation menus (the menu tree, its row actions, locations)
  Maximize2, Download, ImageOff, // a picture and what can be done with it (Share images)
}

