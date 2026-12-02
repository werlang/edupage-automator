# Preferências dos professores → Relações entre cartões

Como as colunas de um formulário de preferências alimentam a aba **Professores → Preferências** e as relações de cartões. Veja o [formato da API](api-behavior.md#7b-card-relationships-relações-entre-cartões).

- O CSV de entrada usa o cabeçalho na primeira linha. O mapeamento abaixo usa as letras das colunas.
- O painel identifica as relações pela nota normalizada. Os IDs variam entre documentos.
- O vínculo professor ↔ relação é `cardrelationships.teacherids` (com `applyto: 0` =
  "Aplicar aos professores selecionados"). "Ninguém" é gravado como `[""]`.

## 1. Colunas do formulário

| Col. | Pergunta (resumida) | Seção | Uso |
|---|---|---|---|
| A | Carimbo de data/hora | — | auditoria |
| B | E-mail | — | identificação (2ª chave) |
| C | Nome | — | identificação (1ª chave) |
| **D** | Qual regra deseja? | todas | **escolhe a seção**: Regra Geral 1 / 2 / 3 / Capacitação |
| **E** | Dias de preparação | Regra 1 | **Preparação …** |
| F | Reunião de quarta 16h45 conta como dia presencial? | Regra 1 | **Não** → fora da aula "Reunião Docente"; qualquer outra coisa (Sim, vazio, sem resposta) → dentro (aba Reuniões) |
| G | Abdicar do dia de preparação (vínculo externo) | Regra 1 | não mapeado (ver §6) |
| **H** | Dias de preparação | Regra 2 | **Preparação …** |
| **I** | Aulas dentro de no máx. 8h? (Sim/Não) | Regra 2 | **Regra Geral 2: Jornada máxima 8h** se "Sim" |
| **J** | Aceita mais de 3 períodos consecutivos da mesma disciplina/turma? | Regra 2 | **Regra 2: Evita mais de 3 perídos…** se "Não quero!" |
| K | Reunião de quarta conta? | Regra 2 | idem F |
| L | Abdicar do dia de preparação | Regra 2 | não mapeado (ver §6) |
| **M** | Turnos indisponíveis — **Manhã** (dias) | Regra 3 | turnos (§5) |
| **N** | Turnos indisponíveis — **Tarde** (dias) | Regra 3 | turnos (§5) |
| **O** | Turnos indisponíveis — **Noite** (dias) | Regra 3 | turnos (§5) |
| P | Reunião de quarta conta? | Regra 3 | idem F |
| Q | Abdicar do dia de preparação | Regra 3 | não mapeado (ver §6) |
| **R** | Dias de preparação | Capacitação | **Preparação …** |
| S, T, U | Projeto PROGEP, comprovante, previsão | Capacitação | não mapeado |
| V | Observações excepcionais (texto livre) | todas | leitura humana |

As colunas repetidas (dias de preparação, reunião, abdicar) existem uma vez por seção do
formulário; só a da seção escolhida em D vem preenchida.

Valores da coluna D (texto completo começa com o rótulo antes de `:`):

| Rótulo | Texto |
|---|---|
| Regra Geral 1 | concentração dos períodos; garantia de 1 dia escolhido, tentando um 2º dia de preparação |
| Regra Geral 2 | garantia de 1 dia escolhido, abrindo mão do 2º dia para reduzir aulas consecutivas (máx. 4 períodos consecutivos ou 2 turmas distintas) |
| Regra Geral 3 | 3 turnos livres na semana + 1 dia de preparação conforme disponibilidade (não pode segunda manhã **e** sexta noite) |
| Capacitação | liberação nos horários da capacitação + 1 dia de preparação |

## 2. Identificar o professor

1. Compare o nome da coluna C com os professores do horário. O painel tenta nome igual, nome contido com o mesmo primeiro nome e primeiro e último nomes.
2. O trecho antes de `@` na coluna B pode corresponder a dois termos do nome concatenados.
3. Correspondências ambíguas ou ausentes aparecem como pendências. Por exemplo, `docente.a@example.test` é um endereço fictício para testes de importação.

## 3. Regras gerais → relações

| Condição no formulário | Relação (nota) | Tipo e parâmetros (como estão hoje) | Efeito |
|---|---|---|---|
| D = Regra Geral 1 | **Regra Geral 1: Tentativa segundo dia livre (efetivo)** | `a_0` Máximo de dias por semana, `param1 = 3`, importância **Alta** | tenta deixar 2 dias sem aula (máx. 3 dias com aula) |
| D = Regra Geral 2 | **Regra Geral 2: Máximo de 4 Períodos Consecutivos** | `a_6` Máximo de períodos consecutivos, `param1 = 4`, Rigoroso | nunca mais de 4 períodos seguidos |
| D = Regra Geral 2 **e** I = "Sim" | **Regra Geral 2: Jornada máxima 8h** | `a_19` Máximo de períodos+janelas por dia, `param1 = 10`, Rigoroso | do primeiro ao último período do dia cabem no máx. 10 períodos |
| D = Regra Geral 2 **e** J = "Não quero!" | **Regra 2: Evita mais de 3 perídos (blocos de 4+ da mesma disciplina)** | `a_10` Máximo de períodos por dia, `param1 = 3`, `applyto = 14` (aulas) | a mesma aula não passa de 3 períodos no dia |
| D = Regra Geral 3 | *(não existe relação "Regra Geral 3")* | — | ver §5 |
| D = Capacitação | **Capacitação: 2 dias Livres** (no lugar da Regra Geral 1) + "Preparação …" da coluna R | `a_0`, `param1 = 3`, Rigoroso | como a Regra 1, mas com 2 dias livres garantidos |
| *(não gerenciada)* | **Garantia de 1 dia Livre** | `a_0`, `param1 = 4`, Rigoroso | máx. 4 dias com aula; o painel não mexe nela desde v1.28 (2026-11-16) — ver §6 |


## 4. Dia de preparação → "Preparação …"

Colunas E (Regra 1) e H (Regra 2). A célula traz os dias separados por vírgula
("Segunda, Sexta"). Nota da relação = `"Preparação "` + dias em ordem da semana unidos por
`" OU "`:

| Resposta | Relação | Como funciona (tipo `a_0` Máximo de dias por semana) |
|---|---|---|
| Sexta | Preparação Sexta | `param1 = 0` nos dias marcados em `positions` → nenhuma aula na sexta |
| Segunda, Sexta | Preparação Segunda OU Sexta | `param1 = 1` em segunda+sexta → no máx. 1 dos dois com aula, o outro fica livre |
| 3 dias (ex.: Segunda OU Terça OU Sexta) | Preparação Segunda OU Terça OU Sexta | `param1 = 2` → um dos três fica livre |

Regra geral: `param1 = (nº de dias marcados) − 1`; a grade `positions[0]` tem `1` em todos os
períodos dos dias marcados.

A relação precisa existir no horário aberto. Uma combinação ausente aparece como pendência na prévia. Para cadastrar uma combinação, confira a nota e os parâmetros de uma relação equivalente no editor.

Grade `positions`: lista de grades no formato do tempo livre; cada string é um dia (seg→sex),
cada caractere um período **pelo número** (`períodos.id`): índice 0 sem uso, 1–6 = M1–M6
(manhã), 7–12 = T1–T6 (tarde), 13–18 = N0–N5 (noite). Algumas relações têm 3 grades; nas de
preparação só a primeira corresponde aos dias da nota. A função das outras não foi provada —
manter como estão ao editar.

## 5. Regra Geral 3: turnos indisponíveis

Colunas M (Manhã), N (Tarde), O (Noite); cada célula traz os dias daquele turno ("Seg, Qui").
O painel sinaliza mais de três turnos e a combinação de segunda de manhã com sexta à noite.

Turno → períodos: Manhã = 1–6 (M1–M6), Tarde = 7–12 (T1–T6), Noite = 13–18 (N0–N5).

**Destino: `teachers.timeoff`** (tempo livre do professor), não uma relação — decisão do
operador em 2026-11-13. O tempo livre do professor da Regra 3 é **substituído** por uma grade
toda disponível com `0` nos turnos marcados — **exceto quarta T5–T6 (períodos 11–12), que fica sempre
disponível** por causa da Reunião Docente, mesmo para quem marcou "Quarta à tarde" (decidido 2026-11-14):

```
[[[seg, ter, qua, qui, sex]]]   cada dia = 19 caracteres, caractere i = período i (0 sem uso)
Professor Exemplo (Tarde Seg, Qui, Sex) → ["1111111000000111111","1111111111111111111","1111111111111111111",
                                "1111111000000111111","1111111000000111111"]
```

A aba "Professores" do painel ("Marcar todos disponíveis") apaga esses turnos; rode
Preferências depois dela.

## 6. Não mapeado (perguntas em aberto)

- **Capacitação**: como a Regra 1, mas na relação
  "Capacitação: 2 dias Livres"; a coluna R vira "Preparação …". "Capacitação SEM disciplinas" não é gerenciada.
- **Garantia de 1 dia Livre**: deixou de ser gerenciada pelo painel (decidido 2026-11-16) — é
  redundante com a "Preparação …" (que já deixa um dia livre) para Regra 1/2/Capacitação. A relação
  fica como está no EduPage. Atenção: para a Regra 3 (sem "Preparação …") era a única trava de dia livre.
- **Abdicar do dia de preparação** (G/L/Q): essas colunas não afetam a regra de preparação aplicada pelo painel.
- **Reunião de quarta conta como dia presencial** (F/K/P): por padrão **todo professor** está na aula "Reunião Docente"
  (sem turma, quarta T5–T6, B05 - Auditório, cartão travado); só quem respondeu **Não** sai (decidido 2026-11-14).
  Sem resposta, em branco ou Capacitação (sem a pergunta) → dentro. Aba Reuniões do painel (v1.16+).
  A "Reunião de Ensino" (terça M5–M6, S05) tem os professores da gestão, marcados à mão no painel.
  Ao criar as disciplinas das reuniões, o painel libera apenas terça M5–M6 para RE e quarta
  T5–T6 para RD no tempo livre da disciplina. Todas as outras posições ficam bloqueadas.
- **Regra 3 + dia de preparação**: não há coluna de dia; quem escolheu a Regra 3 sai das "Preparação …"
- **Professores sem resposta** (cadastrados no EduPage, fora do formulário): tratados como se tivessem
  escolhido **Regra Geral 1 + "Preparação Segunda OU Sexta"** — decidido 2026-11-13.
- **Observações (V)**: texto livre para análise manual.

## 7. Implementação (painel, aba "Preferências")

`src/edupage-tools.browser.js` ≥ v1.1:

1. Carrega o CSV do formulário e compara na hora (só leitura).
2. Casa cada resposta com um professor (§2). Sem par, ou nome repetido → **inconsistência**,
   a resposta fica de fora. Casamentos não exatos aparecem em "Avisos" para revisão.
   Professor que respondeu duas vezes: vale a resposta mais recente.
3. Relações gerenciadas: as 4 regras do §3 e todas as "Preparação …". Para cada professor que
   respondeu (Regra 1, 2, 3 ou Capacitação), a lista de professores dessas relações passa a ser exatamente a do
   formulário (entra onde deve, sai das outras gerenciadas). **Quem não respondeu** (v1.9.2+) entra como
   Regra Geral 1 + "Preparação Segunda OU Sexta", e sai das outras gerenciadas. Nenhuma relação é criada; relação ausente vira
   inconsistência.
4. **Garantia de 1 dia Livre** não é gerenciada (v1.28+): o painel não lê nem altera essa relação.
5. **Ativação**: toda relação gerenciada que termina com 0 professores fica desativada
   (`disabled: true`); com pelo menos 1 professor, ativada. Como todo professor do EduPage
   passa a ter uma resposta (real ou padrão), a lista de cada relação gerenciada é a calculada.
6. Notas repetidas entre as relações gerenciadas (ex.: duas "Preparação Segunda OU Terça") são
   inconsistência: quem escolheu essa opção fica de fora até uma delas ser apagada/renomeada.
7. Regra 3 → `teachers.timeoff` (§5). Regra 3 com mais de 3 turnos ou segunda-manhã + sexta-noite
   vira inconsistência (a resposta ainda é aplicada).
8. "Aplicar preferências": confirmação → backup `audit-preferences-before-*.json` → grava
   `cardrelationships.teacherids` e `teachers.timeoff` → relê e confere cada linha →
   "Desfazer" restaura o backup.
