-- TES-932: the default limits of a custom agent's run were too low for its work (an article, a translation): a run hit its
-- output or step limit before it finished. Every agent stores its limits, the defaults included, so new defaults alone
-- would not reach the agents that exist. A stored value that equals the old default takes the new one; any other number
-- was somebody's choice and stays. What a run may cost (maxRunUsd) and the agents' budgets do not change.
-- The same for the organization templates, and for the template values an agent remembers it took (template.base), so
-- that an agent does not suddenly look as if the project had changed it.
-- As text, because the server writes these columns with JSON.stringify: a key and its number, up to the comma or the brace.
UPDATE ai_agents SET limits = REPLACE(limits, '"maxSteps":10,', '"maxSteps":40,') WHERE kind = 'custom' AND limits LIKE '%"maxSteps":10,%';
UPDATE ai_agents SET limits = REPLACE(limits, '"maxSteps":10}', '"maxSteps":40}') WHERE kind = 'custom' AND limits LIKE '%"maxSteps":10}%';
UPDATE ai_agents SET limits = REPLACE(limits, '"maxToolCalls":30,', '"maxToolCalls":120,') WHERE kind = 'custom' AND limits LIKE '%"maxToolCalls":30,%';
UPDATE ai_agents SET limits = REPLACE(limits, '"maxToolCalls":30}', '"maxToolCalls":120}') WHERE kind = 'custom' AND limits LIKE '%"maxToolCalls":30}%';
UPDATE ai_agents SET limits = REPLACE(limits, '"maxOutputTokens":4096,', '"maxOutputTokens":12000,') WHERE kind = 'custom' AND limits LIKE '%"maxOutputTokens":4096,%';
UPDATE ai_agents SET limits = REPLACE(limits, '"maxOutputTokens":4096}', '"maxOutputTokens":12000}') WHERE kind = 'custom' AND limits LIKE '%"maxOutputTokens":4096}%';
UPDATE ai_agents SET limits = REPLACE(limits, '"maxRunMinutes":10,', '"maxRunMinutes":20,') WHERE kind = 'custom' AND limits LIKE '%"maxRunMinutes":10,%';
UPDATE ai_agents SET limits = REPLACE(limits, '"maxRunMinutes":10}', '"maxRunMinutes":20}') WHERE kind = 'custom' AND limits LIKE '%"maxRunMinutes":10}%';
UPDATE ai_agents SET template = REPLACE(template, '"maxSteps":10,', '"maxSteps":40,') WHERE template LIKE '%"maxSteps":10,%';
UPDATE ai_agents SET template = REPLACE(template, '"maxSteps":10}', '"maxSteps":40}') WHERE template LIKE '%"maxSteps":10}%';
UPDATE ai_agents SET template = REPLACE(template, '"maxToolCalls":30,', '"maxToolCalls":120,') WHERE template LIKE '%"maxToolCalls":30,%';
UPDATE ai_agents SET template = REPLACE(template, '"maxToolCalls":30}', '"maxToolCalls":120}') WHERE template LIKE '%"maxToolCalls":30}%';
UPDATE ai_agents SET template = REPLACE(template, '"maxOutputTokens":4096,', '"maxOutputTokens":12000,') WHERE template LIKE '%"maxOutputTokens":4096,%';
UPDATE ai_agents SET template = REPLACE(template, '"maxOutputTokens":4096}', '"maxOutputTokens":12000}') WHERE template LIKE '%"maxOutputTokens":4096}%';
UPDATE ai_agents SET template = REPLACE(template, '"maxRunMinutes":10,', '"maxRunMinutes":20,') WHERE template LIKE '%"maxRunMinutes":10,%';
UPDATE ai_agents SET template = REPLACE(template, '"maxRunMinutes":10}', '"maxRunMinutes":20}') WHERE template LIKE '%"maxRunMinutes":10}%';
UPDATE ai_agent_templates SET data = REPLACE(data, '"maxSteps":10,', '"maxSteps":40,') WHERE data LIKE '%"maxSteps":10,%';
UPDATE ai_agent_templates SET data = REPLACE(data, '"maxSteps":10}', '"maxSteps":40}') WHERE data LIKE '%"maxSteps":10}%';
UPDATE ai_agent_templates SET data = REPLACE(data, '"maxToolCalls":30,', '"maxToolCalls":120,') WHERE data LIKE '%"maxToolCalls":30,%';
UPDATE ai_agent_templates SET data = REPLACE(data, '"maxToolCalls":30}', '"maxToolCalls":120}') WHERE data LIKE '%"maxToolCalls":30}%';
UPDATE ai_agent_templates SET data = REPLACE(data, '"maxOutputTokens":4096,', '"maxOutputTokens":12000,') WHERE data LIKE '%"maxOutputTokens":4096,%';
UPDATE ai_agent_templates SET data = REPLACE(data, '"maxOutputTokens":4096}', '"maxOutputTokens":12000}') WHERE data LIKE '%"maxOutputTokens":4096}%';
UPDATE ai_agent_templates SET data = REPLACE(data, '"maxRunMinutes":10,', '"maxRunMinutes":20,') WHERE data LIKE '%"maxRunMinutes":10,%';
UPDATE ai_agent_templates SET data = REPLACE(data, '"maxRunMinutes":10}', '"maxRunMinutes":20}') WHERE data LIKE '%"maxRunMinutes":10}%';
