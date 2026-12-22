// The core's tools: each file calls registerToolProvider(...) from '../registry.ts'. An optional module's tools are in its
// definition (src/modules/), not here.
// TES-644: core.ts comes first (its tools lead tools/list).
import './core.ts'
// Keep one import per line (parallel workstreams append here).
import './i18n.ts'
import './agent.ts'
import './dataops.ts' // WS-E
import './structure.ts'
export {}
import './plugins.ts' // WS-A
import './taxonomy.ts'
import './routes.ts' // WS-K
import './admin.ts' // WS-O: API tokens (project and instance)
import './settings.ts' // WS-O: get_settings / update_settings (project, organization, instance), schema ops
import './ops.ts' // WS-O: snapshots, backup targets/schedules, import, promote, deploy
import './content.ts' // WS-O: data-URL uploads, asset/submission deletes, activity, approval requests
import './instance.ts' // WS-O: list_projects, plugins, instance administration
import './media.ts' // WS-P
import './localization.ts' // WS-K 0.5: UI dictionary, copy between locales, translation sync links, redirects
import './releases.ts' // TES-010: releases and scheduled publishing
import './lifecycle.ts' // WS-G (TES-209): set_project_archived
import './embeds.ts' // WS-G (TES-179): resolve_embed, geocode_address
import './live.ts' // TES-008: wait_for_changes
import './instance-status.ts' // TES-630: get_instance_status (health, setup, storage, site address, maintenance, modules)
import './preview.ts' // TES-009: check_preview (0.12.1), decode_stega
import './email.ts' // WS-N: email settings, log, test emails, suppressions, domain check
import './tasks.ts' // 0.17 (WS-C): list_tasks, decide_task (the Tasks queue)
import './inbox.ts' // TES-771: list_inbox; TES-879: update_inbox
import './organizations.ts' // 0.18 (WS-O1): list_organizations and the organizations tool set
import './orientation.ts' // TES-344: whoami, search_docs, read_docs
import './activity.ts' // 0.34 (TES-365): list_activity, get_activity_event
import './knowledge.ts' // 0.37 (TES-375): get_page_tree, get_backlinks, move_page, sync_page_structure
import './trash.ts' // 0.40 (TES-387): list_deleted_documents, restore_deleted_document
import './backups.ts' // TES-430: server backups and the backups hub (instance admins)
import './views.ts' // 0.54 (TES-448): list_views, upsert_view, delete_view, query_view
import './upsert.ts' // TES-488, TES-489: upsert_documents (documents or csv)
import './calendar.ts' // TES-501: list_calendar, reschedule_calendar_entry
import './preview-links.ts' // TES-561: create_preview_link, list_preview_links, update_preview_link, revoke_preview_links
import './integrity.ts' // TES-514: check_data_integrity, clean_up_document_data
import './bulk.ts' // TES-533: run_bulk_action
import './search.ts' // TES-432: search_documents, refresh_search_index
import './passages.ts' // TES-763: get_passages
import './dashboards.ts' // TES-518, TES-640: get_dashboard, get_widget_data
import './transcripts.ts' // TES-457: transcribe_asset
import './members.ts' // feat/org-roles: list_members, list_roles
import './templates.ts' // TES-482 (N1): list_templates, create_template (TES-645: the default template through call_api)
import './mentions.ts' // TES-482 (N3): list_mentionable_people
import './history.ts' // TES-482 (N4): get_revision_diff, restore_revision
import './synced.ts' // TES-482 (N4): add_synced_block, unsync_block, list_synced_block_usages
import './files.ts' // TES-587: list_other_files, copy_file_to_library, clean_up_orphaned_files (toolset media)
import './type-locks.ts' // TES-684: set_type_locked
import './corrections.ts' // TES-567: add_correction
import './sharing.ts' // TES-556: get_document_access, share_document, unshare_document
import './approvals.ts' // TES-694: list_approvals, decide_approval (calls held outside projects)
