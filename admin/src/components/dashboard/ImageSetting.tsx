// A widget setting that names an image of the project's media library (`x-widget: "image"`, the Intro widget's image).
// Project dashboards only.
import { ImagePicker } from '@/components/media/ImagePicker'

export default function ImageSetting({ id, value, onChange, described }: { id: string; value: string; onChange: (v: string | undefined) => void; described?: string }) {
  return <ImagePicker id={id} value={value} onChange={onChange} described={described} />
}
