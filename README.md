# edupage-automator

Painel de operações em lote para o editor de horários do aSc EduPage. O painel roda na sessão autenticada do operador e mostra uma prévia antes de gravar.

## Abrir o painel

1. No Chrome, entre no EduPage da sua instituição e abra o editor de horários em `/timetable/online.php?ttgpid=…`.
2. Abra o console do DevTools e cole o conteúdo de [src/edupage-tools.browser.js](src/edupage-tools.browser.js).
3. Confira o nome do horário aberto no cabeçalho. Escolha uma ferramenta, revise a prévia e confirme as alterações desejadas.

| Grupo | Ferramentas |
| --- | --- |
| Professores | Liberar a disponibilidade de todos os professores, aplicar preferências e editar o tempo livre em lote |
| Cadastros | Criar disciplinas e salas e vincular prioridades de sala às disciplinas |
| Aulas | Criar aulas, alocar reuniões e atendimentos e comparar blocos com um horário anterior |

O painel usa os formatos de [importação documentados](.agents/skills/edupage-csv-imports/SKILL.md). Os cadastros, os períodos e os identificadores vêm do horário aberto. Dados que não puderem ser identificados aparecem na prévia. As operações oferecem backup e verificação conforme a ferramenta.

## Atendimentos

Em **Aulas → Atendimentos**, escolha **Importar CSV** ou **Preencher por professor**.

- **CSV do formulário**. Use as colunas de carimbo de data/hora, e-mail ou nome de usuário e uma coluna por período identificada pelo intervalo, como `MANHÃ [M1] 07:30 - 08:15`. Cada célula lista os dias marcados, como `SEG, QUA`. O painel usa a resposta mais recente e permite vincular logins que não tenham correspondência automática.
- **Preenchimento manual**. Ao selecionar o professor, os horários de atendimento que ele já tem no horário aberto vêm marcados na grade. Ao conferir e aplicar, os períodos marcados são criados e os desmarcados são removidos; ajuste a grade e clique em **Conferir atendimentos**.

A prévia mostra novos horários, cartões existentes e pendências. Após sua confirmação, o painel cria cartões individuais da disciplina **Atendimento**, sem turma e sem sala fixa. **Desfazer último lote** fica disponível na sessão do painel.

Exemplo fictício de CSV:

```csv
Carimbo de data/hora,Endereço de e-mail,MANHÃ [M1] 07:30 - 08:15
15/01/2030 08:00:00,docente.a@example.test,"SEG, QUA"
```

## Tempo livre em lote

Em **Professores → Tempo livre em lote**, carregue os cadastros. Filtre os nomes e siglas com uma expressão regular e mova as disciplinas, professores ou salas desejados para **Selecionados**. Marque os períodos na grade e escolha se quer liberar, bloquear ou deixar livres somente os períodos marcados. Confira a prévia e confirme. O painel baixa um backup e pode desfazer o último lote na sessão.

## Extensão local do Chrome

A extensão abre o mesmo painel na barra lateral nativa do Chrome. Use Chrome 114+
e Node.js 22 ou superior para preparar a pasta de instalação.

1. Na raiz do projeto, rode `node tools/build-chrome-extension.mjs`.
2. Abra `chrome://extensions`, ative **Modo do desenvolvedor** e clique em **Carregar sem compactação**.
3. Selecione a pasta `build/chrome-extension/`.
4. Entre no EduPage, abra o editor de horários e clique em **EduPage Automator** no menu **Extensões** da barra de ferramentas.

A extensão usa a sessão da aba ativa no editor. Ao trocar de aba, o painel suspende as operações do documento anterior.
Volte à aba original para retomar a prévia ou clique em **Conectar a esta aba** para iniciar uma sessão para outro horário.
Mantenha a barra lateral e a aba do horário abertas até o fim de uma gravação.

O pacote contém o código da extensão e do painel. A instalação é local ao perfil do Chrome e dispensa a Chrome Web Store.
As preferências salvas pela extensão ficam no perfil, separadas por site do EduPage.
Para atualizar, gere o pacote novamente e clique em **Recarregar** no cartão da extensão.

## Desenvolvimento

O painel é um único script sem dependências. Para testes locais, use Node.js 22 ou superior.

```sh
node --check src/edupage-tools.browser.js
node --test tests/work/
```

A [conexão Chrome via CDP](tools/cdp/README.md) é opcional. A [arquitetura](docs/architecture.md) descreve o fluxo de gravação. Consulte também a [referência da API](docs/edupage-api.md), as [semânticas verificadas](docs/api-behavior.md) e o [mapeamento de preferências](docs/teacher-preferences.md).

O [schema de propostas do TrocaAula](docs/proposal-schema.md) documenta um contrato de integração. O parser, o resolvedor e o executor de propostas fazem parte do [roteiro](docs/gaps.md).

## Dados locais

Use `csv/` para guardar exportações locais. Mantenha arquivos reais de horários, respostas de formulários e backups fora do controle de versão. Os exemplos versionados usam dados fictícios. Antes de compartilhar capturas ou relatórios operacionais, confira o nome do horário e os dados que eles exibem.

## Licença

O código é distribuído sob a [licença MIT](LICENSE).
