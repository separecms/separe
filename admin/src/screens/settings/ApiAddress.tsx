// TES-417 (0.44): Settings › API: where this project's API answers. Always on the site address
// (<address>/p/<projectId>/v1); with a base domain also on the project host (https://<projectId>.<base>/v1), with the
// client options for it. From GET /v1/projects/:pid (`api`).
import { Link } from 'react-router'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { CodeBlock, CopyButton } from '@/components/app/common'
import { Section } from '@/screens/identity/Shell'

export function ApiAddress() {
  const p = useProject()
  const { me } = useAuth()
  const api = p.api
  if (!api) return null
  const host = api.projectHost
  const snippet = host
    ? `createClient({\n  apiHost: '${host.sdk.apiHost}',\n  useProjectHostname: true,\n  projectId: '${p.pid}',\n  dataset: '${p.project.settings.defaultDataset}',\n})`
    : null
  return (
    <Section headingLevel={2} title="API address" description="Websites, apps and scripts reach this project's API here. Content reads work without a token on public datasets; everything else needs a token.">
      <div className="space-y-4" data-testid="api-address">
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[9rem_1fr]">
          {host && (
            <>
              <dt className="text-muted-foreground">API host</dt>
              <dd className="flex min-w-0 items-center gap-1"><span className="min-w-0 break-all font-mono font-medium" data-testid="api-host">{host.url}</span><CopyButton text={host.url} size="icon-sm" variant="ghost" label="Copy the API host" /></dd>
            </>
          )}
          <dt className="text-muted-foreground">{host ? 'Also at' : 'API'}</dt>
          <dd className="flex min-w-0 items-center gap-1"><span className="min-w-0 break-all font-mono" data-testid="api-url">{api.url}</span><CopyButton text={api.url} size="icon-sm" variant="ghost" label="Copy the API address" /></dd>
        </dl>
        {snippet ? <CodeBlock label="JavaScript client (separe)" lang="js" code={snippet} />
          : <p className="text-xs text-muted-foreground">Project hosts (https://&lt;projectId&gt;.api.example.com) are off on this server.{me?.user.isInstanceAdmin ? <> Turn them on under <Link className="underline underline-offset-2" to="/instance/site">Server admin › Site address</Link>.</> : ' An instance admin can turn them on.'}</p>}
      </div>
    </Section>
  )
}
