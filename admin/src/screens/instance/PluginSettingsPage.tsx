// Server admin › Modules & plugins › Configure (/instance/plugin-settings/<plugin>/<page>): a plugin's server-wide settings,
// apart from its detail page (/instance/plugins/<plugin>). Only plugins that are on for the server have them. The plugin's "Test" (manifest `test`) sits in the header: check after you change.
import { useState } from 'react'
import { CheckCircle2, CircleX, FlaskConical, Loader2 } from 'lucide-react'
import { describeError } from '@/lib/api'
import { instancePluginApi, usePluginCatalog, type PluginTestResult } from '@/lib/plugins'
import { instanceSettingsPath, useInstancePluginSettings } from '@/lib/plugin-settings'
import { PluginSettingsScreen } from '@/components/plugins/SettingsScreen'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'

export function InstancePluginSettings({ name, page }: { name: string; page?: string }) {
  const list = useInstancePluginSettings()
  const plugin = list.data?.plugins.find((p) => p.name === name)
  const entry = usePluginCatalog().data?.plugins.find((p) => p.name === name)
  const [test, setTest] = useState<PluginTestResult | { error: unknown } | null>(null)
  const [testing, setTesting] = useState(false)
  const runTest = async () => {
    setTesting(true); setTest(null)
    try { setTest(await instancePluginApi.test(name)) } catch (e) { setTest({ error: e }) } finally { setTesting(false) }
  }
  return (
    <PluginSettingsScreen scope="instance" name={name} page={page} plugin={plugin} listLoading={list.isLoading} listError={list.error} onRetry={() => list.refetch()}
        pageHref={(pg) => instanceSettingsPath(name, pg)} aboutHref={`/instance/plugins/${encodeURIComponent(name)}`} listHref="/instance/modules?tab=plugins"
        manageHref={`/instance/plugins/${encodeURIComponent(name)}`} manageLabel="Open in Server admin › Modules & plugins"
        actions={entry?.test && plugin ? (
          <Button variant="outline" size="sm" onClick={runTest} disabled={testing} data-testid="plugin-test" title={entry.test.description ?? undefined}>
            {testing ? <Loader2 className="animate-spin" /> : <FlaskConical />}{entry.test.title}
          </Button>
        ) : undefined}
      notice={test ? <TestOutcome t={test} /> : undefined} />
  )
}

function TestOutcome({ t }: { t: PluginTestResult | { error: unknown } }) {
  const [open, setOpen] = useState(false)
  if ('error' in t) { const e = describeError(t.error); return <Alert variant="destructive" data-testid="plugin-test-result"><CircleX /><AlertTitle>{e.title}</AlertTitle>{e.description && <AlertDescription>{e.description}</AlertDescription>}</Alert> }
  return (
    <Alert variant={t.ok ? 'default' : 'destructive'} data-testid="plugin-test-result" data-ok={t.ok}>
      {t.ok ? <CheckCircle2 className="text-emerald-600" /> : <CircleX />}
      <AlertTitle>{t.ok ? 'Passed' : 'Failed'}: {t.summary}</AlertTitle>
      <AlertDescription>
        <p>Checked in {t.project.name} in {t.ms} ms.{t.hint ? ` ${t.hint}` : ''}</p>
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger className="text-xs underline underline-offset-2">{open ? 'Hide' : 'Show'} the answer</CollapsibleTrigger>
          <CollapsibleContent><pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] text-foreground">{JSON.stringify(t.result, null, 2)}</pre></CollapsibleContent>
        </Collapsible>
      </AlertDescription>
    </Alert>
  )
}
