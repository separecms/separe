import { GEOIP_CHECK } from '../setup/doctor-geoip.ts'
import { firewall as service } from '../firewall/index.ts'
import { registerFirewall } from '../server/routes/firewall.ts'
import { defineModule } from './define.ts'

export const firewall = defineModule({
  name: 'firewall',
  adds: () => ({
    doctorChecks: [GEOIP_CHECK],
    settings: [
      { key: 'firewall',
        notInFile: 'firewall settings have their own route: PATCH /v1/projects/<project>/firewall',
        ownRoute: 'PATCH /v1/projects/<project>/firewall { "mode"?, "presets"?, "rules"?, "autoBan"?, "dryRun": true } (a person in the Studio: the firewall is Studio only for agents)' },
    ],
  }),
  routes: [registerFirewall],
  jobs(app) {
    service(app).start() // shared buckets and bans, curated-list updates
    const shared = service(app).sharedInfo()
    if (shared.backend === 'sqlite') console.log(`  Firewall: buckets and bans shared via ${shared.file} (sync every ${shared.intervalMs} ms)`)
  },
})
