// Feature tool modules: each file calls registerToolProvider(...) from '../registry.ts'.
// TES-644: core.ts comes first (its tools lead tools/list).
import './core.ts'
// Keep one import per line (parallel workstreams append here).
import './i18n.ts'
import './agent.ts'
import './forms.ts'
import './dataops.ts' // WS-E
import './structure.ts'
export {}
import './plugins.ts' // WS-A
import './taxonomy.ts'
import './routes.ts' // WS-K
import './admin.ts' // WS-O: API tokens (project and instance)
import './settings.ts' // WS-O: get_settings / update_settings (project, organization, instance), schema ops
import './brand.ts' // TES-830: set_brand_image (project and organization brand images)
import './ops.ts' // WS-O: snapshots, backup targets/schedules, import, promote, deploy
import './content.ts' // WS-O: data-URL uploads, asset/submission deletes, activity, approval requests
import './instance.ts' // WS-O: list_projects, plugins, instance administration
import './media.ts' // WS-P
import './analytics.ts' // WS-N: get_analytics_overview, list_analytics_queries, list_analytics_requests
import './firewall.ts' // WS-W: get_firewall, update_firewall, test_firewall
import './security.ts' // TES-767: list_sign_ins, list_traffic, block_client, unblock_client
import './translation.ts' // WS-T: translation jobs, glossary, review
import './localization.ts' // WS-K 0.5: UI dictionary, copy between locales, translation sync links, redirects
import './releases.ts' // TES-010: releases and scheduled publishing
import './lifecycle.ts' // WS-G (TES-209): set_project_archived
import './embeds.ts' // WS-G (TES-179): resolve_embed, geocode_address
import './live.ts' // TES-008: wait_for_changes
import './instance-status.ts' // TES-630: get_instance_status (health, setup, storage, site address, maintenance, modules)
import './preview.ts' // TES-009: check_preview (0.12.1), decode_stega
import './automations.ts' // TES-281 (WS-M): automation definitions, dry runs and runs
import './email.ts' // WS-N: email settings, log, test emails, suppressions, domain check
import './notifications.ts' // the notifications module: channels, rules and deliveries (module notifications)
import './digests.ts' // TES-819: digests administrators define (module digests)
import './tasks.ts' // 0.17 (WS-C): list_tasks, decide_task (the Tasks queue)
import './inbox.ts' // TES-771: list_inbox
import './organizations.ts' // 0.18 (WS-O1): list_organizations and the organizations tool set
import './orientation.ts' // TES-344: whoami, search_docs, read_docs
import './activity.ts' // 0.34 (TES-365): list_activity, get_activity_event
import './ai.ts' // 0.37 (TES-372): project AI settings, AI usage and the AI log
import './ai-actions.ts' // TES-517 (C5), TES-551: saved AI actions (list, upsert, delete, run)
import './ai-instructions.ts' // TES-551: instructions and the prompt preview
import './ai-agents.ts' // TES-551: agents, runs (M2: custom agents, background runs, revert, kill switches)
import './ai-goals.ts' // TES-773: list_ai_goals, upsert_ai_goal, delete_ai_goal, check_ai_goal, run_ai_goal_fixes (module agents)
import './chat.ts' // TES-833: upsert_chat_connection, test_chat_connection (module chat)
import './ai-memory.ts' // TES-551 (M4, M5): propose_instruction, preferences, feedback, evals, usage per agent
import '../../ai/assistant/tools.ts' // TES-551: the assistant's tools (surface assistant)
import './knowledge.ts' // 0.37 (TES-375): get_page_tree, get_backlinks, move_page, sync_page_structure
import './trash.ts' // 0.40 (TES-387): list_deleted_documents, restore_deleted_document, purge_deleted_document
import './backups.ts' // TES-430: server backups and the backups hub (instance admins)
import './views.ts' // 0.54 (TES-448): list_views, upsert_view, delete_view, query_view
import './upsert.ts' // TES-488, TES-489: upsert_documents (documents or csv)
import './profiles.ts' // TES-483: list_profiles, get_profile, update_profile (module profiles)
import './calendar.ts' // TES-501: list_calendar, reschedule_calendar_entry (module calendar)
import './preview-links.ts' // TES-561: create_preview_link, list_preview_links, update_preview_link, revoke_preview_links (module preview_links)
import './discussions.ts' // TES-585: list_discussions, get_discussion, start_discussion, reply_to_discussion, update_discussion (module discussions)
import './comments.ts' // TES-521: list_comments, add_comment, edit_comment, resolve_comment, delete_comment, list_comment_notifications (module comments)
import './integrity.ts' // TES-514: check_data_integrity, clean_up_document_data
import './bulk.ts' // TES-533: run_bulk_action
import './search.ts' // TES-432: search_documents, refresh_search_index
import './knowledge-base.ts' // TES-763: get_passages; get_knowledge_outline, get_knowledge_entry, search_knowledge_base (module knowledge)
import './dashboards.ts' // TES-518, TES-640: get_dashboard, get_widget_data
import './transcripts.ts' // TES-457: transcribe_asset
import './members.ts' // feat/org-roles: list_members, list_roles, update_members, invite_members
import './templates.ts' // TES-482 (N1): list_templates, create_template (TES-645: the default template through call_api)
import './mentions.ts' // TES-482 (N3): list_mentionable_people
import './history.ts' // TES-482 (N4): get_revision_diff, restore_revision
import './synced.ts' // TES-482 (N4): add_synced_block, unsync_block, list_synced_block_usages
import './notes.ts' // TES-586: list_notes, get_note, write_note, update_note, delete_note, set_note_reminder (module notes)
import './files.ts' // TES-587: list_other_files, delete_other_files, copy_file_to_library, clean_up_orphaned_files (toolset media)
import './type-locks.ts' // TES-684: set_type_locked (module type_locks)
import './corrections.ts' // TES-567: add_correction
import './sharing.ts' // TES-556: get_document_access, share_document, unshare_document
import './approvals.ts' // TES-694: list_approvals, decide_approval (calls held outside projects)
import './updates.ts' // TES-775: start_update (the opt-in updater)
