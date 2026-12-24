// TES-010: Content › Releases: the list and one release.
import { useParams } from 'react-router'
import { ReleaseDetail } from './ReleaseDetail'
import { ReleaseList } from './ReleaseList'

export function ReleasesPage() {
  const { id } = useParams()
  return id ? <ReleaseDetail key={id} id={id} /> : <ReleaseList />
}
