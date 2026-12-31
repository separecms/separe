// TES-485: every write route is accounted for in the activity log. Each POST, PUT, PATCH and DELETE route of the HTTP
// API (and the GET routes that hand out data) is recorded by its handler or service with app.activity.record()
// (RECORDED names the action and the test checks it is in the source), or is exempt with a reason (it changes nothing,
// is someone's own view state, or is recorded elsewhere). A new write route fails this test until it is classified, so
// "is it logged?" is answered on purpose. TES-517 (B18): there are no route rules any more; test/activity-events.test.ts
// makes the calls the rules used to cover and reads their events.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const CONTENT = 'onContentCommit' // the content hook: document.* and asset.* events of every content write
/** Routes their handler or service records: [route pattern, a string the source must contain (the action)]. */
const RECORDED: [RegExp, string][] = [
  // TES-517 (B18): the routes the route rules recorded until 0.68, now recorded by their handlers and services.
  [/^POST \/v1\/projects$/, "'project.created'"], [/^PATCH \/v1\/projects\/:pid$/, "'project.updated'"], [/^DELETE \/v1\/projects\/:pid$/, "'project.trashed'"],
  [/^POST \/v1\/projects\/:pid\/tokens$/, "'token.created'"], [/^DELETE \/v1\/projects\/:pid\/tokens\/:id$/, "'token.deleted'"],
  [/^(PUT|DELETE) \/v1\/projects\/:pid\/brand\/:slot$/, "'project.brand_updated'"], [/^(PUT|DELETE) \/v1\/organizations\/:oid\/brand\/:slot$/, "'organization.brand_updated'"], // TES-830
  [/^POST \/v1\/projects\/:pid\/cors$/, "'cors.added'"], [/^DELETE \/v1\/projects\/:pid\/cors\/:id$/, "'cors.removed'"],
  [/^POST \/v1\/projects\/:pid\/datasets$/, "'dataset.created'"], [/^DELETE \/v1\/projects\/:pid\/datasets\/:name$/, "'dataset.deleted'"], [/^POST \/v1\/projects\/:pid\/datasets\/:name\/copy$/, "'dataset.copied'"],
  [/^POST \/v1\/projects\/:pid\/search\/reindex$/, "'search.reindexed'"], // TES-432
  [/^PATCH \/p\/:pid\/:ver\/access\/:dataset\/:id$/, "'document_access.updated'"], // TES-556 (restricted, updated, opened)
  [/^POST \/v1\/projects\/:pid\/hooks$/, "'webhook.created'"], [/^PATCH \/v1\/projects\/:pid\/hooks\/:id$/, "'webhook.updated'"], [/^POST \/v1\/projects\/:pid\/hooks\/:id\/secret$/, "'webhook.secret_rotated'"],
  [/^DELETE \/v1\/projects\/:pid\/hooks\/:id$/, "'webhook.deleted'"], [/^POST \/v1\/projects\/:pid\/hooks\/:id\/test$/, "'webhook.tested'"], [/^POST \/v1\/projects\/:pid\/hooks\/deliveries\/:id\/retry$/, "'webhook.delivery_retried'"],
  [/^PATCH \/v1\/projects\/:pid\/translation\/settings$/, "'translation.settings_updated'"],
  [/^POST \/v1\/projects\/:pid\/translation\/jobs$/, "'translation.job_created'"], [/^POST \/v1\/projects\/:pid\/translation\/jobs\/:id\/cancel$/, "'translation.job_cancelled'"], [/^POST \/v1\/projects\/:pid\/translation\/jobs\/:id\/resume$/, "'translation.job_resumed'"],
  [/^POST \/v1\/projects\/:pid\/translation\/glossary$/, "'translation.glossary_created'"], [/^PUT \/v1\/projects\/:pid\/translation\/glossary\/:id$/, "'translation.glossary_updated'"], [/^DELETE \/v1\/projects\/:pid\/translation\/glossary\/:id$/, "'translation.glossary_deleted'"],
  [/^(PATCH|PUT) \/v1\/projects\/:pid\/redirect-settings$/, "'redirect.settings_updated'"], [/^POST \/v1\/projects\/:pid\/redirects\/:dataset$/, "'redirect.created'"], [/^POST \/v1\/projects\/:pid\/redirects\/:dataset\/import$/, "'redirect.imported'"],
  [/^POST \/v1\/projects\/:pid\/redirects\/:dataset\/delete$/, "'redirect.deleted'"], [/^PATCH \/v1\/projects\/:pid\/redirects\/:dataset\/:id$/, "'redirect.updated'"],
  [/^PUT \/v1\/projects\/:pid\/structure$/, "'structure.updated'"], [/^DELETE \/v1\/projects\/:pid\/structure$/, "'structure.reset'"],
  [/^PUT \/v1\/projects\/:pid\/sites$/, "'project.sites_updated'"], [/^PATCH \/v1\/projects\/:pid\/i18n$/, "'project.i18n_updated'"], [/^POST \/v1\/projects\/:pid\/routes\/rebuild$/, "'project.routes_rebuilt'"],
  [/^PUT \/v1\/projects\/:pid\/i18n\/dictionary$/, "'dictionary.updated'"], [/^DELETE \/v1\/projects\/:pid\/i18n\/dictionary\/:key$/, "'dictionary.deleted'"],
  [/^PUT \/v1\/projects\/:pid\/type-locks\/:type$/, "'type.locked'"], [/^DELETE \/v1\/projects\/:pid\/type-locks\/:type$/, "'type.unlocked'"], // TES-684
  [/^PUT \/v1\/projects\/:pid\/schema\/owner$/, "'schema.owner_changed'"], [/^POST \/v1\/projects\/:pid\/forms$/, "'form.created'"], [/^PATCH \/v1\/projects\/:pid\/forms\/:type$/, "'form.updated'"],
  [/^POST \/v1\/projects\/:pid\/cache\/invalidate$/, "'cache.invalidated'"], [/^PATCH \/v1\/projects\/:pid\/plugins$/, "'project.plugins'"], [/^PATCH \/v1\/projects\/:pid\/modules$/, "'project.modules'"],
  [/^PATCH \/v1\/projects\/:pid\/backup\/schedules\/:id$/, "'backup_schedule.update'"], [/^POST \/v1\/projects\/:pid\/backup\/schedules\/:id\/run$/, "'backup_schedule.run'"],
  [/^POST \/v1\/projects\/:pid\/snapshots\/prune$/, "'snapshot.prune'"], [/^POST \/v1\/projects\/:pid\/snapshots\/:id\/copy$/, "'snapshot.copy'"],
  [/^POST \/v1\/oauth\/requests\/:id\/approve$/, "'oauth.request_approved'"], [/^POST \/v1\/oauth\/requests\/:id\/deny$/, "'oauth.request_denied'"],
  [/^POST \/v1\/instance\/firewall\/bans$/, "'firewall.ban'"], [/^DELETE \/v1\/instance\/firewall\/bans$/, "'firewall.unban'"],
  [/^POST \/v1\/organizations\/:oid\/invitations\/:id\/resend$/, "'organization.invite.resent'"], [/^POST \/v1\/instance\/email\/test$/, "'email.test_sent'"],
  [/^DELETE \/p\/:pid\/:ver\/ai\/assistant\/conversations\/:id$/, "'ai.conversation_deleted'"],
  [/^DELETE \/v1\/ai\/assistant\/conversations\/:id$/, "'ai.conversation_deleted'"], // TES-781: the assistant outside projects
  [/^POST \/v1\/auth\/handoff$/, "'site_address_handoff'"], // TES-398: the sign-in records auth.login with method site_address_handoff
  [/^PATCH (\/v1\/profiles\/:uid|\/v1\/projects\/:pid\/profiles\/:uid)$/, "'profile.updated'"], [/^PUT \/v1\/profiles\/:uid\/avatar$/, "'profile.avatar_updated'"], [/^DELETE \/v1\/profiles\/:uid\/avatar$/, "'profile.avatar_removed'"], // TES-483
  // TES-501: the calendar. A move records schedule.rescheduled, release.rescheduled or calendar.rescheduled (a planned draft); a planned draft is a content write.
  [/^POST \/p\/:pid\/:ver\/calendar\/:dataset\/reschedule$/, "'calendar.rescheduled'"], [/^POST \/p\/:pid\/:ver\/calendar\/:dataset\/plan$/, CONTENT],
  // TES-517: saved views of every kind. Documents record view.saved and view.deleted; activity and analytics filters are the caller's own.
  [/^(PUT \/v1\/views\/:kind\/:id|POST \/v1\/views\/:kind)$/, "'view.saved'"], [/^DELETE \/v1\/views\/:kind\/:id$/, "'view.deleted'"],
  // TES-725: the project dashboard's definition (src/dashboards/service.ts).
  [/^(PUT|PATCH) \/v1\/dashboards\/:scope\/:id\/definition$/, "'dashboard.updated'"], [/^DELETE \/v1\/dashboards\/:scope\/:id\/definition$/, "'dashboard.reset'"],
  [/^PUT \/v1\/dashboards\/:scope\/:id\/owner$/, "'dashboard.owner_changed'"], // TES-725 (0.135)
  [/^POST \/v1\/dashboards\/:scope\/:id\/templates\/:template\/apply$/, "'dashboard.updated'"], // TES-817: applying a template saves the definition
  [/^POST \/v1\/dashboards\/:scope\/:id\/templates$/, "'dashboard.template_saved'"], [/^DELETE \/v1\/dashboards\/:scope\/:id\/templates\/:template$/, "'dashboard.template_deleted'"], // TES-817 (K3)
  // TES-561: preview links (src/preview-links/service.ts).
  [/^POST \/v1\/projects\/:pid\/preview-links$/, "'preview_link.created'"], [/^PATCH \/v1\/projects\/:pid\/preview-links\/:id$/, "'preview_link.updated'"],
  [/^(DELETE \/v1\/projects\/:pid\/preview-links\/:id|POST \/v1\/projects\/:pid\/preview-links\/revoke)$/, "'preview_link.revoked'"],
  [/^PATCH \/v1\/projects\/:pid\/preview-links\/settings$/, "'preview_link.settings_updated'"],
  [/^POST \/v1\/projects\/:pid\/calendar\/feeds$/, "'calendar.feed_created'"], [/^DELETE \/v1\/calendar\/feeds\/:id$/, "'calendar.feed_revoked'"],
  // The notifications module (src/notifications/service.ts), the same routes at the server, an organization and a project.
  [/^POST \/v1\/(instance|organizations\/:oid|projects\/:pid)\/notification-channels$/, "'notification.channel_created'"], [/^PATCH \/v1\/(instance|organizations\/:oid|projects\/:pid)\/notification-channels\/:id$/, "'notification.channel_updated'"],
  [/^DELETE \/v1\/(instance|organizations\/:oid|projects\/:pid)\/notification-channels\/:id$/, "'notification.channel_deleted'"], [/^POST \/v1\/(instance|organizations\/:oid|projects\/:pid)\/notification-channels\/:id\/test$/, "'notification.channel_tested'"],
  [/^POST \/v1\/(instance|organizations\/:oid|projects\/:pid)\/notification-rules$/, "'notification.rule_created'"], [/^PATCH \/v1\/(instance|organizations\/:oid|projects\/:pid)\/notification-rules\/:id$/, "'notification.rule_updated'"],
  // TES-819: the digests module (src/digest/service.ts).
  [/^POST \/v1\/(organizations\/:oid|projects\/:pid|instance)\/digests$/, "'digest.created'"], [/^PATCH \/v1\/(organizations\/:oid|projects\/:pid|instance)\/digests\/:id$/, "'digest.updated'"],
  [/^DELETE \/v1\/(organizations\/:oid|projects\/:pid|instance)\/digests\/:id$/, "'digest.deleted'"], [/^POST \/v1\/(organizations\/:oid|projects\/:pid|instance)\/digests\/:id\/test$/, "'digest.test_sent'"],
  [/^POST \/v1\/(organizations\/:oid|projects\/:pid|instance)\/digests\/:id\/send$/, "'digest.sent'"], [/^PUT \/v1\/auth\/digests\/:id\/subscription$/, "'digest.subscribed'"],
  [/^PUT \/v1\/(organizations\/:oid|projects\/:pid|instance)\/notification-pauses$/, "'notification.paused'"],
  [/^DELETE \/v1\/(instance|organizations\/:oid|projects\/:pid)\/notification-rules\/:id$/, "'notification.rule_deleted'"], [/^POST \/v1\/(instance|organizations\/:oid|projects\/:pid)\/notification-deliveries\/:id\/retry$/, "'notification.delivery_retried'"],
  // TES-833: chat channels (src/chat/service.ts): a project's connections and a person's linked chat accounts.
  [/^POST \/v1\/projects\/:pid\/chat-connections$/, "'chat.connection_created'"], [/^PATCH \/v1\/projects\/:pid\/chat-connections\/:id$/, "'chat.connection_updated'"],
  [/^DELETE \/v1\/projects\/:pid\/chat-connections\/:id$/, "'chat.connection_deleted'"], [/^POST \/v1\/projects\/:pid\/chat-connections\/:id\/test$/, "'chat.connection_tested'"],
  [/^DELETE \/v1\/auth\/chat-links\/:id$/, "'chat.account_unlinked'"],
  // TES-586: notes (src/notes/service.ts). Shared notes only: a personal note leaves no trace for others.
  [/^POST \/p\/:pid\/:ver\/notes\/:dataset$/, "'note.created'"], [/^PATCH \/p\/:pid\/:ver\/notes\/:dataset\/:id$/, "'note.updated'"], [/^DELETE \/p\/:pid\/:ver\/notes\/:dataset\/:id$/, "'note.deleted'"],
  [/^POST \/p\/:pid\/:ver\/notes\/:dataset\/:id\/revisions\/restore$/, "'note.restored'"],
  [/^POST \/p\/:pid\/:ver\/notes\/:dataset\/notebooks$/, "'notebook.created'"], [/^PATCH \/p\/:pid\/:ver\/notes\/:dataset\/notebooks\/:id$/, "'notebook.updated'"], [/^DELETE \/p\/:pid\/:ver\/notes\/:dataset\/notebooks\/:id$/, "'notebook.deleted'"],
  [/^POST \/p\/:pid\/:ver\/notes\/:dataset\/:id\/follow$/, "'note.subscribers_added'"], // TES-649: and note.subscribers_removed
  [/^POST \/p\/:pid\/:ver\/notes\/:dataset\/:id\/reminders$/, "'note.reminder_set'"], [/^DELETE \/p\/:pid\/:ver\/notes\/:dataset\/:id\/reminders\/:rid$/, "'note.reminder_removed'"],
  // TES-521: comments (src/comments/service.ts).
  // TES-587: Attachments (src/files/service.ts, src/files/orphans.ts).
  [/^POST \/v1\/projects\/:pid\/files\/delete$/, "'file.deleted'"], [/^POST \/v1\/projects\/:pid\/files\/copy-to-library$/, "'file.copied_to_library'"],
  [/^POST \/v1\/projects\/:pid\/files\/orphans\/cleanup$/, "'files.orphans_cleaned'"],
  [/^POST \/p\/:pid\/:ver\/comments\/:dataset$/, "'comment.created'"], [/^PATCH \/p\/:pid\/:ver\/comments\/:dataset\/:id$/, "'comment.edited'"],
  [/^POST \/p\/:pid\/:ver\/comments\/:dataset\/:id\/resolve$/, "'comment.resolved'"], [/^DELETE \/p\/:pid\/:ver\/comments\/:dataset\/:id$/, "'comment.trashed'"],
  // TES-585: discussions (src/discussions/service.ts).
  [/^POST \/v1\/projects\/:pid\/discussions$/, "'discussion.started'"], [/^POST \/v1\/projects\/:pid\/discussions\/:id\/replies$/, "'discussion.replied'"],
  [/^PATCH \/v1\/projects\/:pid\/discussions\/:id$/, "'discussion.updated'"], [/^DELETE \/v1\/projects\/:pid\/discussions\/:id$/, "'discussion.trashed'"],
  [/^PATCH \/v1\/projects\/:pid\/discussions\/posts\/:postId$/, "'discussion.post_edited'"],
  [/^DELETE \/v1\/projects\/:pid\/discussions\/posts\/:postId$/, "'discussion.post_trashed'"],
  [/^POST \/v1\/projects\/:pid\/discussions\/categories$/, "'discussion.category_created'"], [/^PATCH \/v1\/projects\/:pid\/discussions\/categories\/:cid$/, "'discussion.category_updated'"],
  [/^DELETE \/v1\/projects\/:pid\/discussions\/categories\/:cid$/, "'discussion.category_deleted'"],
  [/^POST \/v1\/see-as$/, "'see_as.started'"], [/^PATCH \/v1\/see-as$/, "'see_as.changes_allowed'"], [/^DELETE \/v1\/see-as$/, "'see_as.ended'"], // TES-493
  [/^POST \/v1\/auth\/forgot-password$/, "'auth.password.reset_requested'"], [/^POST \/v1\/auth\/reset-password$/, "'auth.password.reset'"],
  [/^POST \/v1\/auth\/email$/, "'auth.email.change_requested'"], [/^POST \/v1\/auth\/confirm-email$/, "'auth.email.changed'"],
  [/^(DELETE \/v1\/auth\/sessions\/:sid|POST \/v1\/auth\/sessions\/revoke-others|POST \/v1\/instance\/users\/:id\/sessions\/revoke|DELETE \/v1\/instance\/users\/:id\/sessions\/:sid)$/, "'auth.session.revoked'"],
  [/^PATCH \/v1\/projects\/:pid\/feeds$/, "'feeds.settings_updated'"], // 0.99 (TES-557)
  [/^PATCH \/v1\/instance\/sessions$/, "'instance.sessions_updated'"], [/^PATCH \/v1\/instance\/geocode$/, "'instance.geocode_updated'"], /* TES-655 */ [/^PATCH \/v1\/instance\/search-engines$/, "'instance.search_engines_updated'"], /* TES-765 */ [/^DELETE \/v1\/instance\/sessions$/, "'instance.sessions_reset'"],
  [/^POST \/v1\/auth\/2fa\/enable$/, "'auth.2fa.enabled'"], [/^POST \/v1\/auth\/2fa\/disable$/, "'auth.2fa.disabled'"], [/^POST \/v1\/auth\/2fa\/recovery-codes$/, "'auth.2fa.recovery_regenerated'"],
  [/^DELETE \/v1\/instance\/users\/:id\/2fa$/, "'auth.2fa.reset'"],
  // TES-835: the two-factor policies of the three levels and their reminders.
  [/^PATCH \/v1\/(instance|organizations\/:oid|projects\/:pid)\/ai\/instructions\/built-in$/, "'ai.built_in_instructions_updated'"], // TES-944
  [/^PATCH \/v1\/(instance|organizations\/:oid|projects\/:pid)\/two-factor$/, "'auth.2fa.policy_updated'"], [/^POST \/v1\/(instance|organizations\/:oid|projects\/:pid)\/two-factor\/reminders$/, "'auth.2fa.reminders_sent'"],
  [/^(POST \/v1\/instance\/users|POST \/v1\/auth\/setup)$/, "'user.created'"], [/^(PATCH \/v1\/instance\/users\/:id|PATCH \/v1\/auth\/me)$/, "'user.updated'"], [/^DELETE \/v1\/instance\/users\/:id$/, "'user.deleted'"],
  [/^PATCH \/v1\/instance\/users$/, "'user.disabled'"], // TES-715: the bulk change records user.disabled, user.enabled, user.promoted or user.demoted per account
  [/^PATCH \/v1\/auth\/notifications$/, "'user.notifications_updated'"], // TES-530
  [/^POST \/v1\/email\/unsubscribe\/:token$/, "'user.unsubscribed'"], // TES-530 (0.77): the one-click unsubscribe link
  [/^POST \/v1\/instance\/users\/:id\/reset-link$/, "'user.reset_link'"],
  [/^POST (\/v1\/instance\/invitations|\/v1\/projects\/:pid\/invitations)$/, "'invite.created'"], [/^POST (\/v1\/instance\/invitations|\/v1\/projects\/:pid\/invitations)\/:id\/resend$/, "'invite.resent'"],
  [/^DELETE (\/v1\/instance\/invitations|\/v1\/projects\/:pid\/invitations)\/:id$/, "'invite.revoked'"], [/^POST \/v1\/auth\/accept-invite$/, "'invite.accepted'"],
  [/^POST \/v1\/projects\/:pid\/members$/, "'member.added'"], [/^POST \/v1\/projects\/:pid\/hand-over$/, "'member.handed_over'"], [/^PATCH \/v1\/projects\/:pid\/members\/:uid$/, "'member.role_changed'"], [/^DELETE \/v1\/projects\/:pid\/members\/:uid$/, "'member.removed'"],
  [/^POST \/v1\/projects\/:pid\/roles$/, "'role.created'"], [/^PATCH \/v1\/projects\/:pid\/roles\/:id$/, "'role.updated'"], [/^DELETE \/v1\/projects\/:pid\/roles\/:id$/, "'role.deleted'"],
  [/^PATCH \/v1\/auth\/agent-grants\/:id$/, "'oauth.grant_updated'"],
  [/^(DELETE \/v1\/projects\/:pid\/oauth\/grants\/:id|DELETE \/v1\/auth\/agent-grants\/:id)$/, "'oauth.grant_revoked'"],
  [/^POST \/p\/:pid\/:ver\/agent\/action\/:dataset$/, "'agent.action'"],
  [/^POST \/v1\/auth\/login(\/2fa)?$/, "'auth.login'"], [/^POST \/v1\/auth\/logout$/, "'auth.logout'"],
  // TES-582: single sign-on (src/auth/sso/settings.ts and sign-in.ts record).
  [/^(PUT|DELETE) \/v1\/organizations\/:oid\/sso\/provider(\/draft)?$/, "'organization.sso_updated'"], [/^PATCH \/v1\/organizations\/:oid\/sso$/, "'organization.sso_required'"], [/^DELETE \/v1\/organizations\/:oid\/sso$/, "'organization.sso_deleted'"],
  [/^POST \/v1\/organizations\/:oid\/sso\/enable$/, "'organization.sso_enabled'"], [/^POST \/v1\/organizations\/:oid\/sso\/disable$/, "'organization.sso_disabled'"],
  [/^POST \/v1\/organizations\/:oid\/sso\/domains$/, "'organization.sso_domain_added'"], [/^DELETE \/v1\/organizations\/:oid\/sso\/domains\/:id$/, "'organization.sso_domain_removed'"],
  [/^POST \/v1\/(organizations\/:oid\/sso\/domains\/:id\/verify|instance\/sso\/:id\/domains\/:did\/confirm)$/, "'organization.sso_domain_verified'"],
  [/^PATCH \/v1\/instance\/sso\/:id$/, "'organization.sso_reach_updated'"], [/^DELETE \/v1\/(organizations\/:oid\/sso\/people\/:uid|auth\/sso\/account\/:id)$/, "'organization.sso_unlinked'"],
  [/^POST \/v1\/auth\/sso\/(link|confirm)$/, "'organization.sso_linked'"],
  // TES-537: a sign-in link (src/auth/magic-link.ts records auth.magic_link_sent; using one records auth.login with method magic_link).
  [/^POST \/v1\/auth\/magic-link$/, "'auth.magic_link_sent'"], [/^POST \/v1\/auth\/magic-link\/verify$/, "'magic_link'"],
  [/^PATCH \/v1\/instance\/sign-in-methods$/, "'instance.sign_in_methods_updated'"],
  [/^PATCH \/v1\/instance\/allowed-addresses$/, "'instance.allowed_addresses_updated'"],
  [/^POST \/v1\/auth\/step-up\/link$/, "'auth.step_up_link_sent'"], [/^POST \/v1\/auth\/step-up\/verify$/, "'auth.step_up'"], // TES-537: the step-up confirmation
  [/^POST \/v1\/auth\/step-up\/remember$/, "'auth.step_up_remembered'"], [/^DELETE \/v1\/auth\/step-up\/remember$/, "'auth.step_up_remember_ended'"], // TES-693
  [/^POST \/v1\/organizations\/:oid\/project-snapshots\/:source\/:id\/new-project$/, "'project.created'"],
  [/^DELETE \/v1\/(organizations\/:oid|instance)\/backups\/kept\/:projectId$/, "'organization.backup.kept_deleted'"], // TES-925
  [/^POST \/v1\/organizations\/:oid\/deleted-projects\/:id\/restore$/, "'project.restored'"], [/^DELETE \/v1\/organizations\/:oid\/deleted-projects\/:id$/, "'project.deleted'"], [/^PATCH \/v1\/instance\/deleted-projects$/, "'instance.project_trash_updated'"], // TES-925
  [/^POST \/v1\/projects\/:pid\/(archive|unarchive)$/, "'project.archived'"], [/^PATCH \/v1\/projects\/:pid\/tokens\/:id$/, "'token.policy_changed'"],
  [/^PATCH \/v1\/projects\/:pid\/datasets\/:name$/, "'dataset.updated'"],
  [/^(POST|DELETE) \/v1\/projects\/:pid\/datasets\/:name\/operation-freeze(\/:id)?$/, "'dataset.updated'"], // TES-531
  [/^(POST \/v1\/projects\/:pid\/schema\/deploy|(PUT|PATCH) \/v1\/projects\/:pid\/schema|PUT \/v1\/projects\/:pid\/schema\/types\/:name|POST \/v1\/projects\/:pid\/schema\/types\/:name\/members|DELETE \/v1\/projects\/:pid\/schema\/types\/:name)$/, "'schema.saved'"],
  [/^POST \/p\/:pid\/:ver\/data\/(doc|mutate|actions|upsert|csv|bulk)\/:dataset$/, CONTENT], // TES-488, TES-489: upsert and CSV import write through actions; TES-533: bulk actions, a content event per document
  [/^POST \/p\/:pid\/:ver\/data\/integrity\/:dataset\/clean$/, "'data_integrity.cleaned'"], // TES-514: plus a content event per document
  [/^(POST|PATCH|PUT|DELETE) \/p\/:pid\/:ver\/assets\/(images|files|import|:dataset)(\/.*)?$/, CONTENT],
  [/^POST \/v1\/projects\/:pid\/media\/rewrite-urls$/, CONTENT], [/^POST \/v1\/projects\/:pid\/embeds\/refresh$/, CONTENT],
  [/^POST \/p\/:pid\/:ver\/forms\/:dataset\/:type$/, CONTENT], [/^PATCH \/p\/:pid\/:ver\/forms\/:dataset\/:type\/submissions$/, CONTENT],
  [/^POST \/p\/:pid\/:ver\/notes\/:dataset\/:id\/copy$/, CONTENT], // TES-891: the new page; the note does not change
  [/^(POST|DELETE) \/p\/:pid\/:ver\/forms\/:dataset\/:type\/submissions\/:id\/notes(\/:key)?$/, CONTENT], // TES-486: notes are submission metadata
  [/^POST \/p\/:pid\/:ver\/forms\/:dataset\/:type\/submissions\/delete$/, 'submissions.erased'],
  [/^POST \/p\/:pid\/:ver\/(taxonomies|tree)\/:dataset\/:type\/(import|merge|move|delete|sync-structure)$/, CONTENT],
  [/^POST \/v1\/projects\/:pid\/datasets\/:dataset\/views\/:id\/rows$/, CONTENT], [/^POST \/v1\/projects\/:pid\/datasets\/:dataset\/views\/:id\/export$/, "'view.exported'"], // TES-489
  [/^PATCH \/v1\/projects\/:pid\/datasets\/:dataset\/types\/:type\/header$/, "'view.header_saved'"], // TES-522 (0.77): the database header of a type
  [/^POST \/v1\/projects\/:pid\/datasets\/:dataset\/templates(\/:id\/use)?$/, CONTENT], // TES-482 (N1): saving and using a template are content writes
  [/^PUT \/v1\/projects\/:pid\/datasets\/:dataset\/types\/:type\/default-template$/, "'template.default_set'"],
  [/^POST \/v1\/projects\/:pid\/translation\/(jobs\/:id\/submit|review)$/, CONTENT],
  [/^PATCH \/v1\/instance\/plugins$/, "'instance.plugins'"], [/^POST \/v1\/instance\/plugins\/:name\/install$/, "'instance.plugin_installed'"],
  [/^POST \/v1\/instance\/plugins\/:name\/uninstall$/, "'instance.plugin_uninstalled'"], [/^PUT \/v1\/instance\/plugins\/:name\/(options|settings\/:page)$/, "'instance.plugin_options_updated'"],
  [/^PUT \/v1\/projects\/:pid\/plugins\/:name\/settings\/:page$/, "'plugin_settings.updated'"],
  [/^DELETE \/v1\/projects\/:pid\/plugins\/:name\/jobs\/:id$/, "'project.plugin_job_cancelled'"], // TES-534
  [/^PUT \/v1\/projects\/:pid\/settings-file$/, "'project.settings_file_pushed'"], // TES-535 (each part also records its own route's event)
  [/^POST \/p\/:pid\/:ver\/import\/:dataset$/, "'dataops.import'"] /* TES-622 */, [/^POST \/p\/:pid\/:ver\/import\/:dataset\/notion$/, "'dataops.import_notion'"], /* TES-482 (N4) */ [/^POST \/v1\/projects\/:pid\/export$/, "'dataops.export'"], // TES-517 C13: POST takes the options as a body
  [/^POST \/v1\/projects\/:pid\/backup\/targets$/, "'backup_target.create'"], [/^PATCH \/v1\/projects\/:pid\/backup\/targets\/:id$/, "'backup_target.update'"], [/^DELETE \/v1\/projects\/:pid\/backup\/targets\/:id$/, "'backup_target.delete'"],
  [/^POST \/v1\/projects\/:pid\/backup\/schedules$/, "'backup_schedule.create'"], [/^DELETE \/v1\/projects\/:pid\/backup\/schedules\/:id$/, "'backup_schedule.delete'"],
  [/^POST \/v1\/projects\/:pid\/snapshots$/, "'snapshot.create'"], [/^POST \/v1\/projects\/:pid\/snapshots\/:id\/restore$/, "'snapshot.restore'"], [/^DELETE \/v1\/projects\/:pid\/snapshots\/:id$/, "'snapshot.delete'"],
  [/^POST \/v1\/projects\/:pid\/datasets\/:name\/promote$/, "'dataset.promote'"], [/^POST \/v1\/projects\/:pid\/copy-to-server$/, "'dataops.copied_to_server'"], [/^POST \/v1\/projects\/:pid\/migrate\/rename-field$/, "'schema.rename_field'"],
  [/^POST \/mcp$/, "'mcp.tool'"], [/^POST \/mcp\/:address$/, "'mcp.tool'"],
  // TES-1012: custom MCP servers.
  [/^POST \/v1\/projects\/:pid\/mcp-servers$/, "'mcp_server.created'"], [/^PATCH \/v1\/projects\/:pid\/mcp-servers\/:id$/, "'mcp_server.updated'"], [/^DELETE \/v1\/projects\/:pid\/mcp-servers\/:id$/, "'mcp_server.deleted'"],
  [/^POST \/v1\/projects\/:pid\/mcp-servers\/:id\/tokens$/, "'mcp_server.token_created'"], [/^DELETE \/v1\/projects\/:pid\/mcp-servers\/:id\/tokens\/:token$/, "'mcp_server.token_deleted'"],
  [/^DELETE \/v1\/projects\/:pid\/mcp-servers\/:id\/connections\/:grant$/, "'mcp_server.disconnected'"],
  [/^POST (\/v1\/projects\/:pid|\/p\/:pid\/:ver)\/i18n\/dictionary\/missing$/, "'dictionary.register'"],
  [/^PATCH \/v1\/projects\/:pid\/embed\/settings$/, "'project.embed_token_set'"], [/^PATCH \/v1\/instance\/embed\/settings$/, "'instance.embed_token_set'"],
  [/^POST \/v1\/auth\/agent-tokens$/, "'agent_token.created'"], [/^PATCH \/v1\/auth\/agent-tokens\/:id$/, "'agent_token.updated'"], [/^DELETE \/v1\/auth\/agent-tokens\/:id$/, "'agent_token.revoked'"],
  [/^PATCH \/v1\/projects\/:pid\/analytics\/settings$/, "'analytics.settings_updated'"], [/^POST \/v1\/projects\/:pid\/analytics\/alerts\/test$/, "'analytics.alert_tested'"],
  [/^DELETE \/v1\/projects\/:pid\/analytics$/, "'analytics.erased'"],
  [/^POST \/v1\/(projects\/:pid\/|organizations\/:oid\/|instance\/)?activity\/archive\/run$/, "'activity.archived'"],
  [/^PATCH \/v1\/(projects\/:pid\/|organizations\/:oid\/|instance\/)?activity\/settings$/, "'activity.settings_updated'"], [/^PUT \/v1\/instance\/logging$/, "'instance.logging_limits_updated'"],
  [/^PATCH \/v1\/(projects\/:pid\/|instance\/)?firewall$/, "'firewall.update'"], [/^POST \/v1\/projects\/:pid\/firewall\/bans$/, "'firewall.ban'"], [/^DELETE \/v1\/projects\/:pid\/firewall\/bans$/, "'firewall.unban'"],
  [/^POST \/v1\/instance\/firewall\/(block|unblock|allow)$/, "'firewall.update'"], [/^PATCH \/v1\/instance\/security\/settings$/, "'instance.security_log_updated'"], // TES-767
  [/^POST \/v1\/instance\/firewall\/lists$/, "'firewall.lists.update'"], [/^PUT \/v1\/instance\/firewall\/lists\/sources$/, "'firewall.lists.sources'"], [/^POST \/v1\/instance\/firewall\/lists\/check$/, "'firewall.lists.check'"], [/^POST \/v1\/instance\/firewall\/lists\/apply$/, "'firewall.lists.apply'"],
  [/^POST \/p\/:pid\/:ver\/schedules\/:dataset$/, "'schedule.created'"], [/^DELETE \/p\/:pid\/:ver\/schedules\/:dataset\/:id$/, "'schedule.cancelled'"],
  [/^POST \/v1\/projects\/:pid\/history\/prune$/, "'history.pruned'"], [/^POST \/p\/:pid\/:ver\/trash\/:dataset\/restore$/, CONTENT], [/^POST \/p\/:pid\/:ver\/trash\/:dataset\/purge$/, "'document.purged'"],
  [/^PATCH \/v1\/organizations\/:oid\/backups$/, "'organization.backup.policy'"], [/^POST \/v1\/organizations\/:oid\/backups\/targets$/, "'organization.backup.target.created'"], [/^PATCH \/v1\/organizations\/:oid\/backups\/targets\/:id$/, "'organization.backup.target.updated'"], [/^DELETE \/v1\/organizations\/:oid\/backups\/targets\/:id$/, "'organization.backup.target.deleted'"], [/^POST \/v1\/organizations\/:oid\/backups\/run$/, "'snapshot.create'"], // TES-925
  [/^PATCH \/v1\/instance\/backups\/settings$/, "'backups.settings'"], [/^POST \/v1\/instance\/backups\/targets$/, "'backups.target.create'"], [/^PATCH \/v1\/instance\/backups\/targets\/:id$/, "'backups.target.update'"],
  [/^DELETE \/v1\/instance\/backups\/targets\/:id$/, "'backups.target.delete'"], [/^POST \/v1\/instance\/backups\/run$/, "'backups.server.create'"], [/^POST \/v1\/instance\/backups\/archives\/:id\/verify$/, "'backups.server.verify'"],
  [/^DELETE \/v1\/instance\/backups\/archives\/:id$/, "'backups.server.delete'"], [/^POST \/v1\/instance\/backups\/archives\/:id\/download$/, "'backups.server.download'"],
  [/^POST \/v1\/instance\/backups\/archives\/:id\/restore$/, "'backups.server.restore.requested'"], [/^POST \/v1\/instance\/backups\/restore\/cancel$/, "'backups.server.restore.cancelled'"],
  [/^POST \/v1\/instance\/backups\/restore\/confirm$/, "'backups.server.restore.confirmed'"], [/^PUT \/v1\/instance\/backups\/projects\/:pid$/, "'backups.project.on'"],
  [/^PUT \/v1\/projects\/:pid\/automations\/:id$/, "'automation.saved'"], [/^DELETE \/v1\/projects\/:pid\/automations\/:id$/, "'automation.deleted'"], [/^PATCH \/v1\/projects\/:pid\/automations\/:id$/, "'automation.enabled'"],
  [/^POST \/v1\/projects\/:pid\/automations\/:id\/hook-key$/, "'automation.hook_key_rotated'"], [/^POST \/v1\/projects\/:pid\/automations\/:id\/hook-secret$/, "'automation.hook_secret_set'"], [/^DELETE \/v1\/projects\/:pid\/automations\/:id\/hook-secret$/, "'automation.hook_secret_cleared'"], [/^POST \/v1\/projects\/:pid\/automations\/:id\/run$/, "'automation.run'"],
  [/^POST \/v1\/projects\/:pid\/automations\/templates\/:tid$/, "'automation.created_from_template'"], [/^POST \/v1\/projects\/:pid\/automations\/:id\/versions\/:version\/restore$/, "'automation.version_restored'"], // TES-774
  [/^POST \/v1\/projects\/:pid\/automation-runs\/:runId\/retry$/, "'automation.retried'"], [/^POST \/v1\/projects\/:pid\/automation-runs\/:runId\/cancel$/, "'automation.run_cancelled'"],
  [/^(PUT|DELETE) \/v1\/projects\/:pid\/automation-secrets\/:name$/, "'automation_secret.deleted'"], [/^POST \/v1\/projects\/:pid\/automation-alerts\/:automationId\/acknowledge$/, "'automation.alert_acknowledged'"],
  [/^PATCH \/v1\/projects\/:pid\/email$/, "'email.settings_updated'"], [/^POST \/v1\/projects\/:pid\/email\/events-token$/, "'email.events_token_rotated'"], [/^POST \/v1\/projects\/:pid\/email\/test$/, "'email.test_sent'"],
  [/^POST (\/v1\/projects\/:pid)?\/v1\/instance\/email\/messages\/:id\/resend$|^POST \/v1\/(projects\/:pid\/|instance\/)?email\/messages\/:id\/resend$/, "'email.resent'"],
  [/^POST \/v1\/projects\/:pid\/email\/suppressions$/, "'email.suppression_added'"], [/^DELETE \/v1\/projects\/:pid\/email\/suppressions\/:address$/, "'email.suppression_removed'"],
  [/^PATCH \/v1\/instance\/email$/, "'instance.email_updated'"], [/^DELETE \/v1\/instance\/email$/, "'instance.email_reset'"], [/^PATCH \/v1\/organizations\/:oid\/email$/, "'organization.email_updated'"], [/^POST \/v1\/organizations\/:oid\/email\/test$/, "'email.test_sent'"], [/^DELETE \/v1\/organizations\/:oid\/email$/, "'organization.email_reset'"],
  [/^PATCH \/v1\/instance\/ai$/, "'instance.ai_updated'"], [/^DELETE \/v1\/instance\/ai$/, "'instance.ai_reset'"], [/^PATCH \/v1\/organizations\/:oid\/ai$/, "'organization.ai_updated'"], [/^DELETE \/v1\/organizations\/:oid\/ai$/, "'organization.ai_reset'"], [/^PATCH \/v1\/projects\/:pid\/ai$/, "'ai.settings_updated'"],
  // TES-517 (C5), TES-551: saved AI actions (src/ai/saved-actions.ts).
  [/^POST \/v1\/projects\/:pid\/ai\/actions$/, "'ai.action_created'"], [/^PUT \/v1\/projects\/:pid\/ai\/actions\/:id$/, "'ai.action_updated'"],
  [/^DELETE \/v1\/projects\/:pid\/ai\/actions\/:id$/, "'ai.action_deleted'"], [/^POST \/v1\/projects\/:pid\/ai\/actions\/:id\/run$/, "'ai.action_run'"],
  // TES-551: instructions at every level (src/ai/instructions/service.ts) and the built-in agents (src/ai/agents.ts).
  [/^POST \/v1\/(instance|organizations\/:oid|projects\/:pid)\/ai\/instructions$/, "'ai.instruction_created'"],
  [/^PUT \/v1\/(instance|organizations\/:oid|projects\/:pid)\/ai\/instructions\/:id$/, "'ai.instruction_updated'"],
  [/^DELETE \/v1\/(instance|organizations\/:oid|projects\/:pid)\/ai\/instructions\/:id$/, "'ai.instruction_deleted'"],
  [/^POST \/v1\/(instance|organizations\/:oid|projects\/:pid)\/ai\/instructions\/:id\/restore$/, "'ai.instruction_restored'"],
  [/^(PUT \/v1\/projects\/:pid\/ai\/agents\/:id|POST \/v1\/projects\/:pid\/ai\/agents\/:id\/enabled)$/, "'ai.agent_updated'"],
  // TES-551 (M4): your preferences (level user), proposals and their review (src/ai/memory.ts).
  [/^POST \/v1\/auth\/ai\/instructions$/, "'ai.instruction_created'"], [/^PUT \/v1\/auth\/ai\/instructions\/:id$/, "'ai.instruction_updated'"],
  [/^DELETE \/v1\/auth\/ai\/instructions\/:id$/, "'ai.instruction_deleted'"], [/^POST \/v1\/projects\/:pid\/ai\/instructions\/propose$/, "'ai.instruction_proposed'"],
  [/^POST \/v1\/(auth|projects\/:pid)\/ai\/instructions\/:id\/accept$/, "'ai.instruction_accepted'"], [/^POST \/v1\/(auth|projects\/:pid)\/ai\/instructions\/:id\/reject$/, "'ai.instruction_rejected'"],
  // TES-551 (M5): feedback, eval cases and runs, the trace export (src/ai/evals/).
  [/^POST \/v1\/projects\/:pid\/ai\/feedback$/, "'ai.feedback_added'"],
  [/^POST \/v1\/projects\/:pid\/ai\/evals\/cases$/, "'ai.eval_case_created'"], [/^PUT \/v1\/projects\/:pid\/ai\/evals\/cases\/:id$/, "'ai.eval_case_updated'"], [/^DELETE \/v1\/projects\/:pid\/ai\/evals\/cases\/:id$/, "'ai.eval_case_deleted'"],
  [/^POST \/v1\/projects\/:pid\/ai\/evals\/run$/, "'ai.eval_run_started'"], [/^POST \/v1\/projects\/:pid\/ai\/evals\/runs\/:id\/cancel$/, "'ai.eval_run_cancelled'"],
  [/^PUT \/v1\/instance\/ai\/telemetry$/, "'instance.ai_telemetry_updated'"], [/^POST \/v1\/instance\/ai\/telemetry\/test$/, "'instance.ai_telemetry_tested'"],
  // TES-551 (M2): custom agents, their runs and the kill switches.
  [/^POST \/v1\/projects\/:pid\/ai\/agents$/, "'ai.agent_created'"],
  [/^DELETE \/v1\/projects\/:pid\/ai\/agents\/:id$/, "'ai.agent_deleted'"],
  [/^PUT \/v1\/(instance|organizations\/:oid|projects\/:pid)\/ai\/agents\/pause$/, "'ai.agents_paused'"],
  [/^POST \/v1\/projects\/:pid\/ai\/runs$/, "'ai.run_started'"],
  [/^POST \/v1\/projects\/:pid\/ai\/runs\/:id\/cancel$/, "'ai.run_cancelled'"],
  [/^POST \/v1\/projects\/:pid\/ai\/runs\/:id\/pause$/, "'ai.run_paused'"], // TES-844
  [/^POST \/v1\/projects\/:pid\/ai\/runs\/:id\/resume$/, "'ai.run_resumed'"],
  [/^POST \/v1\/projects\/:pid\/ai\/runs\/:id\/take-over$/, "'ai.run_taken_over'"],
  [/^POST \/v1\/projects\/:pid\/ai\/runs\/:id\/revert$/, "'ai.run_reverted'"],
  [/^POST \/v1\/projects\/:pid\/ai\/runs\/:id\/replay$/, "'ai.run_replayed'"], // TES-772
  [/^POST \/v1\/projects\/:pid\/ai\/runs\/:id\/continue$/, "'ai.run_continued'"], // TES-932
  // TES-773: standing goals of custom agents (src/ai/goals/service.ts).
  [/^POST \/v1\/projects\/:pid\/ai\/agents\/:id\/goals$/, "'ai.goal_created'"], [/^PUT \/v1\/projects\/:pid\/ai\/agents\/:id\/goals\/:goal$/, "'ai.goal_updated'"],
  [/^DELETE \/v1\/projects\/:pid\/ai\/agents\/:id\/goals\/:goal$/, "'ai.goal_deleted'"], [/^POST \/v1\/projects\/:pid\/ai\/agents\/:id\/goals\/:goal\/check$/, "'ai.goal_checked'"],
  [/^POST \/v1\/projects\/:pid\/ai\/agents\/:id\/goals\/:goal\/fix$/, "'ai.goal_fix_started'"],
  // TES-551 (M6): organization agent templates and their copies (src/ai/agent-templates.ts).
  [/^POST \/v1\/organizations\/:oid\/ai\/agent-templates$/, "'ai.agent_template_created'"], [/^PUT \/v1\/organizations\/:oid\/ai\/agent-templates\/:id$/, "'ai.agent_template_updated'"],
  [/^DELETE \/v1\/organizations\/:oid\/ai\/agent-templates\/:id$/, "'ai.agent_template_deleted'"], [/^POST \/v1\/projects\/:pid\/ai\/agents\/from-template$/, "'ai.agent_template_copied'"],
  [/^POST \/v1\/projects\/:pid\/ai\/agents\/:id\/update-from-template$/, "'ai.agent_updated'"],
  [/^POST \/v1\/projects\/:pid\/ai\/recipes\/:id\/install$/, "'ai.recipe_installed'"],
  [/^POST \/p\/:pid\/:ver\/ai\/assistant\/:dataset$/, "'ai.assistant_message'"], [/^POST \/p\/:pid\/:ver\/ai\/assistant\/:dataset\/proposals\/:id\/apply$/, "'ai.proposal_applied'"], [/^POST \/p\/:pid\/:ver\/ai\/assistant\/:dataset\/proposals\/:id\/discard$/, "'ai.proposal_discarded'"],
  [/^POST \/p\/:pid\/:ver\/ai\/assistant\/:dataset\/proposals\/:id\/request$/, "'ai.proposal_sent_to_tasks'"], // TES-456
  [/^POST \/p\/:pid\/:ver\/ai\/assistant\/:dataset\/proposals\/:id\/undo$/, "'ai.proposal_undone'"], // TES-945
  [/^PATCH \/v1\/(instance|organizations\/:oid|projects\/:pid)\/ai\/personas$/, "'ai.personas_updated'"], // TES-777
  // TES-770: "Remember this?" saves through saveInstruction (ai.instruction_created, or ai.instruction_proposed for a
  // suggestion) and Undo through deleteInstruction (ai.instruction_deleted); a dismissed card is the person's own view state.
  [/^POST (\/p\/:pid\/:ver\/ai\/assistant\/:dataset|\/v1\/ai\/assistant)\/memory$/, "'ai.instruction_created'"],
  [/^POST (\/p\/:pid\/:ver\/ai\/assistant\/:dataset|\/v1\/ai\/assistant)\/memory\/:id\/undo$/, "'ai.instruction_deleted'"],
  [/^POST \/v1\/ai\/assistant$/, "'ai.assistant_message'"], [/^POST \/v1\/ai\/assistant\/calls\/:id\/run$/, "'ai.call_approved'"], [/^POST \/v1\/ai\/assistant\/calls\/:id\/cancel$/, "'ai.call_rejected'"], // TES-781
  [/^POST \/p\/:pid\/:ver\/ai\/assistant\/:dataset\/calls\/:id\/run$/, "'ai.call_approved'"], [/^POST \/p\/:pid\/:ver\/ai\/assistant\/:dataset\/calls\/:id\/cancel$/, "'ai.call_rejected'"], // 2026-11-24: assistant tools
  [/^PATCH \/v1\/instance\/modules$/, "'instance.modules'"], [/^PATCH \/v1\/organizations\/:oid\/modules$/, "'organization.modules'"], [/^PATCH \/v1\/organizations\/:oid\/plugins$/, "'organization.plugins'"],
  [/^POST \/v1\/projects\/:pid\/tasks\/(:id\/)?decide$/, "'agent_approval.rejected'"],
  [/^PUT \/v1\/projects\/:pid\/approval-rules$/, "'project.approval_rules_updated'"], // TES-771
  [/^PUT \/v1\/organizations\/:oid\/approval-rules$/, "'organization.approval_rules_updated'"], [/^PUT \/v1\/instance\/approval-rules$/, "'instance.approval_rules_updated'"], // TES-890
  [/^POST \/v1\/projects\/:pid\/inbox\/review-requests$/, "'document.review_requested'"], // TES-771
  [/^POST \/v1\/inbox\/tasks\/:id\/decide$/, "'agent_approval.rejected'"], // TES-694: approvals outside projects (src/agent/approvals.ts)
  [/^PUT \/v1\/instance\/site-address$/, "'instance.site_address_changed'"], [/^PUT \/v1\/instance\/site-address\/base-domain$/, "'instance.base_domain_changed'"], [/^DELETE \/v1\/instance\/site-address\/previous$/, "'instance.site_address_redirect_ended'"],
  [/^PUT \/v1\/instance\/site-address\/reach-probe$/, "'instance.reach_probe_changed'"], // TES-399
  [/^PUT \/v1\/instance\/site-address\/serve-probe$/, "'instance.serve_probe_changed'"], // TES-888
  [/^PATCH \/v1\/(instance|organizations\/:oid|projects\/:pid)\/client-details$/, "'client_details.settings_updated'"], // TES-700
  [/^POST \/v1\/organizations$/, "'organization.created'"], [/^PATCH \/v1\/organizations\/:oid$/, "'organization.updated'"], [/^DELETE \/v1\/organizations\/:oid$/, "'organization.deleted'"],
  [/^POST \/v1\/organizations\/:oid\/members$/, "'organization.member.added'"], [/^PATCH \/v1\/organizations\/:oid\/members\/:userId$/, "'organization.member.role_changed'"], [/^DELETE \/v1\/organizations\/:oid\/members\/:userId$/, "'organization.member.removed'"],
  [/^DELETE \/v1\/organizations\/:oid\/invitations\/:id$/, "'organization.invite.revoked'"], [/^POST \/v1\/organizations\/:oid\/projects$/, "'project.created'"], [/^POST \/v1\/projects\/:pid\/transfer$/, "'project.transferred'"],
  [/^POST \/v1\/organizations\/:oid\/tokens$/, "'organization.token.created'"], [/^PATCH \/v1\/organizations\/:oid\/tokens\/:id$/, "'organization.token.updated'"], [/^DELETE \/v1\/organizations\/:oid\/tokens\/:id$/, "'organization.token.deleted'"],
  [/^DELETE \/v1\/organizations\/:oid\/agent-connections\/:id$/, "'agent_connection.revoked'"],
  // feat/org-roles: organization roles; bulk changes record one member event per change (src/identity/bulk-members.ts).
  [/^POST \/v1\/organizations\/:oid\/roles$/, "'organization.role.created'"], [/^PATCH \/v1\/organizations\/:oid\/roles\/:id$/, "'organization.role.updated'"], [/^DELETE \/v1\/organizations\/:oid\/roles\/:id$/, "'organization.role.deleted'"],
  [/^PATCH \/v1\/projects\/:pid\/members$/, "'member.role_changed'"], [/^PATCH \/v1\/organizations\/:oid\/members$/, "'member.role_changed'"],
  [/^POST \/v1\/instance\/file-moves\/retry$/, "'visibility.files_retried'"], // TES-509
  [/^POST \/v1\/instance\/updates\/start$/, "'instance.update_started'"], // TES-775: the finish is instance.update_finished (src/updates/updater.ts)
  [/^POST \/v1\/instance\/tokens$/, "'instance_token.created'"], [/^DELETE \/v1\/instance\/tokens\/:id$/, "'instance_token.revoked'"],  [/^POST \/v1\/instance\/database\/maintenance$/, "'database.maintenance'"], // TES-460: one event per finished run (src/store/maintenance/)
]
/** Routes that are not activity events, and why. */
const EXEMPT: [RegExp, string][] = [
  [/^POST \/v1\/auth\/sso\/(lookup|link\/check)$/, 'TES-582: reads: whether a domain has single sign-on, and what waits for a confirmation; the address and the ticket are in the body to keep them out of access logs'],
  [/^POST \/v1\/organizations\/:oid\/sso\/test$/, 'TES-582: only the address at the provider; the way back records organization.sso_tested'],
  [/^POST \/v1\/instance\/allowed-addresses\/test$/, 'a read: whether an address is on the list; the address is in the body to keep it out of access logs'],
  [/^POST \/v1\/projects\/:pid\/ai\/agents\/:id\/goals\/try$/, 'TES-935: a read: what a check of a goal nobody saved would find; nothing is stored'],
  [/^POST \/v1\/(organizations\/:oid|projects\/:pid|instance)\/digests(\/:id)?\/preview$/, 'TES-819: a read: the digest rendered for the caller (or a definition not saved yet); a preview as one recipient records digest.previewed'],
  [/^POST \/v1\/auth\/chat-link-codes$/, 'TES-833: a one-time code for the person\'s own chat account, valid 10 minutes; linking with it records chat.account_linked'],
  [/^POST \/p\/:pid\/:ver\/chat\/:id\/events$/, 'TES-833: the chat platform\'s events; what they cause records its own entry (chat.account_linked, chat.account_unlinked, the assistant\'s AI calls and writes, the decisions of tasks, calls and proposals)'],
  [/^POST \/v1\/projects\/:pid\/ai\/prompt\/preview$/, 'TES-551: a read with its options in the body (what a model would receive); it calls no model and writes nothing'],
  [/^POST \/v1\/projects\/:pid\/ai\/actions\/draft$/, 'TES-770: a read: the draft of a saved AI action made from a conversation; nothing is saved until the person saves it (ai.action_created)'],
  [/^POST \/p\/:pid\/:ver\/releases\/:dataset\/:id\/summary\/draft$/, 'TES-772: a read: a drafted release summary returned for review; nothing is saved until the person saves it (release.updated)'],
  [/^POST \/v1\/projects\/:pid\/ai\/evals\/cases\/from-run$/, 'TES-551 (M5): a read: the draft of an eval case made from a run; nothing is saved'],
  [/^PUT \/v1\/projects\/:pid\/datasets\/:name\/operation-freeze\/:id$/, 'TES-531: renews the expiry of a freeze its starter holds; the start and the end are recorded (dataset.updated)'],
  [/^POST \/v1\/projects\/:pid\/comments\/notifications\/read$/, 'TES-521: a person marks their own notifications read (their own view state)'],
  [/^POST \/v1\/projects\/:pid\/inbox\/state$/, 'TES-771: a person snoozes, finishes or reads their own Inbox items (their own view state)'],
  [/^PUT \/v1\/projects\/:pid\/inbox\/subscriptions$/, 'TES-771: a person follows a saved view for themselves (their own notifications)'],
  [/^POST \/p\/:pid\/:ver\/notes\/:dataset\/:id\/read$/, 'TES-586: a person marks their own notices about a note read when they open it (their own view state)'],
  [/^POST \/p\/:pid\/:ver\/comments\/:dataset\/counts$/, 'TES-538: a read with its ids in the body (long lists); it writes nothing'],
  [/^(POST|DELETE) (\/p\/:pid\/:ver\/ai\/assistant\/:dataset|\/v1\/ai\/assistant)\/attachments(\/:id)?$/, 'TES-770: a person\'s private upload for their next assistant message (or its removal) before sending; the message that sends it records ai.assistant_message'],
  [/^(POST|DELETE) \/p\/:pid\/:ver\/comments\/:dataset\/attachments(\/:aid)?$/, 'feat/comment-attachments: a person\'s pending upload (or its removal) before sending; the comment write that sends it records comment.created or comment.edited with the number of files'],
  [/^(POST|DELETE) \/p\/:pid\/:ver\/comments\/:dataset\/:id\/reactions$/, 'feat/comment-attachments: an emoji reaction, shown on the comment with the person\'s name; it changes no text and notifies nobody'],
  [/^(POST|DELETE) \/v1\/projects\/:pid\/discussions\/attachments(\/:aid)?$/, 'TES-585: a person\'s pending upload (or its removal) before sending; the post that sends it records discussion.started, discussion.replied or discussion.post_edited with the number of files'],
  [/^(POST|DELETE) \/v1\/projects\/:pid\/discussions\/posts\/:postId\/reactions$/, 'TES-585: an emoji reaction on a post, shown with the person\'s name; it changes no text and notifies nobody'],
  [/^POST \/v1\/projects\/:pid\/discussions\/:id\/(follow|read)$/, 'TES-585: a person\'s own follow and read state of a discussion (their own view state)'],
  [/^PATCH \/v1\/comments\/settings$/, 'TES-521: a person\'s own comment email switches (their own preference)'],
  [/^PATCH \/v1\/projects\/:pid\/retention$/, 'TES-517 (B14): it writes through the settings routes of each log (activity, analytics, email, AI, project), which record their own events'],
  [/^POST \/v1\/projects\/:pid\/schema\/propose$/, 'an AI proposal of a type; it writes nothing (the AI call is in the AI log)'], // TES-480
  [/^POST \/v1\/projects\/:pid\/schema\/types\/:name\/computed-preview$/, 'the preview of a rollup or formula; it writes nothing (a read as the caller)'], // TES-482 (N2)
  [/^POST \/p\/:pid\/:ver\/data\/presence\/:dataset$/, 'TES-434: presence heartbeats (who has a document open); ephemeral, expires in seconds, never content'],
  [/^POST \/p\/:pid\/:ver\/data\/(query|graphql|validate)\/:dataset$/, 'reads and checks (analytics records them)'],
  [/^POST \/p\/:pid\/:ver\/search\/:dataset$/, 'TES-432: a search with its options in the body; it writes nothing (analytics records it)'],
  [/^POST \/v1\/search$/, 'TES-664: a search of every project with its options in the body; it writes nothing'],
  [/^POST \/p\/:pid\/:ver\/data\/integrity\/:dataset\/check$/, 'TES-514: a check of documents as given (no change)'],
  [/^POST \/v1\/auth\/(setup\/check|accept-invite\/check|reset-password\/check|session)$/, 'checks (TES-680: a ticket in the body, nothing changes), and the refresh of the caller\'s own session'],
  [/^POST \/v1\/auth\/2fa\/setup$/, 'starts enrolment; auth.2fa.enabled records the change when it completes'],
  [/^POST \/v1\/auth\/two-factor\/remind-later$/, 'TES-835: hides the person\'s own prompt for a day (their own reminder state, no change to the account or a policy)'],
  [/^POST \/oauth\/(register|token|revoke)$/, 'the OAuth protocol endpoints of clients; consent is recorded (oauth.request_approved), grant revocations by people too'],
  [/^POST \/v1\/projects\/:pid\/schema\/typescript\/queries$/, 'generates TypeScript types (no change)'],
  [/^POST \/p\/:pid\/:ver\/assets\/:dataset\/zip$/, 'a download of files the caller can read (in analytics)'],
  [/^POST \/v1\/projects\/:pid\/files\/zip$/, 'TES-587: a download of files the caller manages (a download log for sensitive files is a later item)'],
  [/^POST \/v1\/projects\/:pid\/files\/orphans\/scan$/, 'TES-587: queues a read-only scan; the cleanup it may lead to records files.orphans_cleaned'],
  [/^POST \/p\/:pid\/:ver\/forms\/:dataset\/:type\/test$|^POST \/v1\/projects\/:pid\/forms\/from-html$/, 'checks a form without storing anything'],
  [/^POST \/p\/:pid\/:ver\/structure\/:dataset\/resolve$|^POST \/p\/:pid\/:ver\/routes\/:dataset\/urls$|^POST \/v1\/projects\/:pid\/embed\/resolve$/, 'reads'],
  [/^POST \/v1\/(instance|projects\/:pid)\/plugins\/:name\/settings\/:page\/preview$|^POST \/v1\/instance\/plugins\/:name\/test$/, 'previews and self-tests (no change)'],
  [/^POST \/v1\/projects\/:pid\/backup\/targets\/:id\/test$|^POST \/v1\/(instance|organizations\/:oid)\/backups\/targets\/:id\/test$/, 'tests a connection (no change)'],
  [/^POST \/v1\/projects\/:pid\/snapshots\/rescan$/, 'rebuilds the list of existing snapshot files'],
  [/^(PUT|DELETE) \/v1\/projects\/:pid\/backup\/store\/\*$/, 'single objects another server writes as its backup target (one per file); the snapshot is recorded where it is made'],
  [/^DELETE \/mcp(\/:address)?$/, 'ends an MCP session'],
  [/^POST \/v1\/projects\/:pid\/mcp-servers\/preview$/, 'TES-1012: a read: what a definition nobody saved would show; the definition is in the body'],
  [/^POST \/v1\/projects\/:pid\/firewall\/test$|^POST \/v1\/instance\/firewall\/test$/, 'simulates a request against the rules'],
  [/^POST \/v1\/projects\/:pid\/firewall\/report$/, 'a website reports its firewall counts (analytics)'],
  [/^POST \/v1\/projects\/:pid\/translation\/memory\/lookup$/, 'a read'],
  [/^POST \/v1\/instance\/backups\/settings\/preview$|^POST \/v1\/instance\/backups\/archives\/:id\/restore\/review$/, 'previews (no change)'],
  [/^POST \/p\/:pid\/:ver\/preview\/:dataset\/(token|check)$/, 'short-lived preview links and checks (analytics)'],
  [/^POST \/v1\/projects\/:pid\/roles\/check$/, 'TES-583: a read: what a write limit would allow, before a role or a token gets it'],
  [/^POST \/v1\/projects\/:pid\/automations\/(validate|dry-run)$/, 'checks and dry runs (no change)'],
  [/^POST \/p\/:pid\/:ver\/automations\/:id\/hooks\/:key$/, 'an incoming webhook; the run is in the automation\'s history and its writes are events with via automation'],
  [/^POST \/v1\/(projects\/:pid\/|organizations\/:oid\/|instance\/)?email\/domain-check$/, 'a DNS check'],
  [/^POST \/p\/:pid\/:ver\/email\/events\/:provider$/, 'provider delivery events (the email log)'],
  [/^POST \/v1\/(instance|organizations\/:oid)\/ai\/(test|models)$|^POST \/v1\/projects\/:pid\/ai\/test$/, 'calls to the AI provider without a change; the AI log records AI calls'],
  [/^POST (\/p\/:pid\/:ver\/ai\/assistant\/:dataset|\/v1\/ai\/assistant)\/transcribe$/, 'TES-1000: a person\'s spoken message as text for the message box; nothing is stored, the model call is in the AI log'],
  [/^PATCH \/p\/:pid\/:ver\/ai\/assistant\/conversations\/:id$/, 'renames or pins the caller\'s own conversation (moving it to Craft records ai.conversation_moved)'],
  [/^PATCH \/v1\/ai\/assistant\/conversations\/:id$/, 'renames the caller\'s own conversation (TES-781: outside projects)'],
  [/^PUT \/v1\/projects\/:pid\/onboarding$|^PATCH \/v1\/instance\/setup$/, 'the Studio\'s onboarding and setup checklist state'],
  [/^(PATCH|DELETE) \/v1\/auth\/onboarding$/, 'TES-778: the person\'s own welcome and tour state'],
  [/^DELETE \/v1\/projects\/:pid\/members\/:uid\/onboarding$/, "'member.onboarding_reset'"],
  [/^POST \/v1\/instance\/site-address\/(check|check-outside)$/, 'a check (TES-399: from outside too)'],
  [/^POST \/v1\/reach-probe$/, 'TES-399: the reachability probe for other servers stores and logs nothing by design'],
]
/** GET routes that hand data out of the server and must be recorded (exports and downloads). */
const DATA_OUT: [RegExp, string][] = [
  [/^GET \/v1\/(projects\/:pid|organizations\/:oid)?\/?activity\/export$|^GET \/v1\/(projects\/:pid\/|organizations\/:oid\/|instance\/)?activity\/(export|archives\/:month)$/, "'activity.exported'"],
  [/^GET \/v1\/projects\/:pid\/export$/, "'dataops.export'"],
  [/^GET \/v1\/(projects\/:pid\/)?analytics\/export$/, "'analytics.exported'"],
  [/^GET \/v1\/instance\/(security\/sign-ins|firewall\/traffic)\/export$/, "'security.exported'"], // TES-767
  [/^GET \/v1\/projects\/:pid\/snapshots\/:id\/download$/, "'snapshot.download'"],
  [/^GET \/p\/:pid\/:ver\/forms\/:dataset\/:type\/export$/, "'submissions.exported'"],
]

function sourceText(): string {
  const out: string[] = []
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) out.push(readFileSync(p, 'utf8')) } }
  walk(join(import.meta.dirname, '../src'))
  return out.join('\n')
}

test('every write route records an activity event or says why not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-coverage-'))
  try {
    const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
    const http = createHttpApp(app) as unknown as { routes: { method: string; path: string }[] }
    const src = sourceText()
    const missing: string[] = [], evidence: string[] = []
    const seen = new Set<string>()
    for (const r of http.routes) {
      const key = `${r.method} ${r.path}`
      if (seen.has(key) || !/^(POST|PUT|PATCH|DELETE)$/.test(r.method)) continue
      seen.add(key)
      const rec = RECORDED.find(([re]) => re.test(key))
      if (rec) { if (!src.includes(rec[1])) evidence.push(`${key}: ${rec[1]}`); continue }
      if (EXEMPT.some(([re]) => re.test(key))) continue
      missing.push(key)
    }
    assert.deepEqual(missing, [], 'Write routes neither recorded nor exempt (record the event in the handler or service with app.activity.record and list the action in RECORDED, or list the route in EXEMPT with a reason)')
    assert.deepEqual(evidence, [], 'RECORDED names an action the source does not contain')
    // Downloads and exports are recorded too.
    const gets = [...new Set(http.routes.filter((r) => r.method === 'GET').map((r) => `${r.method} ${r.path}`))]
    for (const [re, action] of DATA_OUT) {
      assert.ok(gets.some((k) => re.test(k)), `no route matches ${re}`)
      assert.ok(src.includes(action), action)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
