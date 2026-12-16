# Checklist manual — execução de proposta TrocaAula no EduPage (v1)

Use **apenas um horário descartável** no EduPage e dados fictícios/de teste. Não publique alterações em horários reais durante esta validação. O e-mail de resumo é disparado pelo TrocaAula somente após a confirmação do Portão 2.

## Preparação

1. **Subir o TrocaAula e aplicar a migration**
   - No worktree do TrocaAula, rode:
     ```bash
     docker compose -f compose.dev.yaml up -d
     docker compose -f compose.dev.yaml exec api npm run db:migrate
     ```
   - Confirme que a migration `006_add_proposal_tt_executions.sql` foi aplicada (`proposal_tt_executions` existe e `proposals` tem `tt_execution_status`/`admin_email_status`).
   - Para o teste manual, mantenha `TT_EXECUTION_GATE_ADMIN_EMAIL=true` (default) e opcionalmente `TT_EXECUTION_LEASE_SECONDS=900`.

2. **Gerar o build de desenvolvimento da extensão**
   - No worktree do `edupage-automator`, rode:
     ```bash
     node tools/build-chrome-extension.mjs --dev
     ```
   - Confirme que `build/chrome-extension/manifest.json` contém `http://localhost/*` e `http://127.0.0.1/*` em `host_permissions` e `http://localhost/admin*` / `http://127.0.0.1/admin*` em `content_scripts[0].matches`.
   - Lembre que `build/` é gerado localmente e não deve ser commitado.

3. **Carregar a extensão unpacked no Chrome autenticado**
   - Abra `chrome://extensions`, ative o **Modo do desenvolvedor** e clique em **Carregar sem compactação** apontando para `build/chrome-extension/`.
   - Confirme que a extensão **EduPage Automator** aparece habilitada, sem erros no service worker, e fixe o ícone/barra lateral se necessário.
   - Abra o `/admin` do TrocaAula e o editor do EduPage no **horário descartável** (`/timetable/online.php?ttgpid=…`) em abas da mesma janela.

4. **Verificar o botão "Executar no TT" no `/admin`**
   - Faça login no `/admin`, abra a aba **Propostas de Troca** e localize uma proposta `accepted` com execução `Pendente TT` (`not_started`) ou `Falha TT` (`failed`).
   - Confirme a presença do badge de execução TT, dos filtros de execução e do botão **Executar no TT** (ou **Tentar novamente** quando `failed`).
   - Clique em **Executar no TT**: deve abrir (ou focar) a aba `extension/executor.html?proposalId=…&adminTabId=…`. Sem a extensão instalada, o `/admin` deve mostrar o modal explicativo de instalação.

5. **Validar o Portão 1 e o aviso de horário semanal**
   - Em `executor.html`, selecione a aba do editor do EduPage descartável e clique em **Conectar**.
   - Confira: ID da proposta, `reviewFlow`, `ttgpid`, URL/título do documento alvo, o banner fixo informando que a mudança altera o **horário regular semanal (todas as semanas)**, a tabela de diff antes → depois e eventuais colisões (`warnings`) ou bloqueadores (`blockers`).
   - Com bloqueadores (`!canExecute`), o botão **Aplicar alterações no EduPage** deve ficar desabilitado.
   - Sem bloqueadores, marque o checkbox de confirmação do documento alvo; só então o botão **Aplicar alterações no EduPage** deve habilitar.

6. **Aplicar, conferir a releitura verificada e o backup**
   - Clique em **Aplicar alterações no EduPage**.
   - Confirme que a página mostra a execução em andamento (lotes limitados) e depois abre o **Portão 2** somente com `verification.allVerified === true`.
   - Confira o log de eventos, a contagem de campos verificados e que nenhuma verificação falhou; disponibilize/baixe o **backup JSON** local e valide que o arquivo contém o estado anterior das aulas/cartões tocados.
   - Opcional: teste recarregar a aba do executor após a escrita verificada; o checkpoint `tt_exec:<proposalId>` em `chrome.storage.session` deve restaurar diretamente o Portão 2 **sem reexecutar escrita no EduPage**.

7. **Salvar manualmente no TT, marcar o checkbox e confirmar**
   - Clique em **Ir para a aba do EduPage**, confira visualmente o horário alterado e clique em **Salvar/Publicar** manualmente no TT.
   - Volte ao `executor.html` e marque o checkbox obrigatório **"Conferi o log de alterações e salvei/publiquei o horário no EduPage"**.
   - Só com a verificação aprovada e o checkbox marcado, clique em **Confirmar execução e notificar TrocaAula**.
   - Em sucesso (`200`), confirme que a página informa a conclusão, limpa o checkpoint e exibe o status do e-mail de resumo (se `emailStatus === 'failed'`, deve aparecer o aviso para usar **Reenviar e-mail de resumo** no `/admin`).

8. **Conferir o `/admin` e o e-mail de resumo único**
   - No `/admin`, atualize a lista (a página também recarrega ao receber `TA_TT_EXECUTION_UPDATED`): a proposta deve aparecer como **Executada no TT**, com `adminEmailStatus` indicando e-mail enviado (`sent`).
   - No modal de detalhe, confira a seção **Execução no EduPage (TT)** com histórico de tentativas (`attemptNumber`, operador, `ttgpid`, status, campos e verificação).
   - Verifique a caixa de entrada do `ADMIN_EMAIL`: deve haver **exatamente 1** e-mail de resumo para essa execução (nem no aceite/override anterior, nem duplicado em replay/atualização).
   - Confira também que nenhum e-mail de resumo foi enviado em caso de falha/cancelamento antes da confirmação.

## Critérios de aceite do teste manual

- [ ] Botão/funcionalidade **Executar no TT** aparece apenas para propostas aprovadas elegíveis e abre o executor dedicado.
- [ ] Portão 1 exige revisão do diff, aviso semanal visível e checkbox do documento alvo.
- [ ] Escrita em lotes para no primeiro erro; falhas chamam `/fail` e não enviam e-mail de resumo.
- [ ] Backup JSON local disponível e releitura campo a campo 100% verificada antes do Portão 2.
- [ ] Portão 2 nunca completa automaticamente; exige salvar manualmente no TT + checkbox + confirmação.
- [ ] Reload após `awaiting_confirmation` restaura o Portão 2 sem reescrever no TT.
- [ ] `/admin` mostra `Executada no TT` e exatamente 1 e-mail de resumo ao admin.

## Registro da execução

Anote dados fictícios/IDs do horário descartável, data/hora, operador e resultado de cada passo. Não anexe cookies, `__gsh`, links de revisão, backups reais ou dados pessoais ao repositório.
