# edupage-automator

O painel em `src/edupage-tools.browser.js` opera no editor autenticado de horários do EduPage. As propostas do TrocaAula têm um schema e um exemplo em `src/`. O fluxo de integração é descrito em `docs/agent-workflow.md`.

## Segurança de gravação

1. Toda gravação exige que o operador aprove a lista de operações e o horário de destino.
2. Resolva IDs com os dados do horário aberto. Trate correspondências ambíguas e registros incompletos como pendências. Pare em caso de sessão expirada, documento fechado ou resposta inesperada.
3. Gere o payload por código. Faça backup, grave em lotes, releia e verifique os campos antes de reportar sucesso. Respeite os efeitos em cascata documentados em `docs/api-behavior.md`.
4. Não versione exportações reais, logs de acesso, relatórios de auditoria, backups ou dados pessoais. Use exemplos fictícios.
5. Use apenas o Chrome autenticado do operador via `tools/cdp/cdp.mjs` para testes no EduPage real. O acesso depende de autorização e do documento correto. A suíte local usa simuladores.

## Onde começar

- Leia `docs/architecture.md`, `docs/edupage-api.md` e `docs/api-behavior.md` para entender o fluxo e a API.
- Use `.agents/skills/edupage-tools-panel/SKILL.md` para alterações no painel, `.agents/skills/edupage-csv-imports/SKILL.md` para formatos de entrada, `.agents/skills/edupage-browser/SKILL.md` para validação no navegador e `.agents/skills/edupage-api/SKILL.md` para payloads.
- Preserve o script único e rode `node --check src/edupage-tools.browser.js` e `node --test tests/work/`.
