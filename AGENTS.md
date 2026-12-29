# Backend do Tecnologias no Diabetes

API do site [tecnologiasnodiabetes.com.br](https://tecnologiasnodiabetes.com.br): contadores de acesso, quiz, votos do "Isso ajudou?" do FAQ, proxy do Nightscout e o assistente com IA ("Pergunte ao TnD"). O site é estático e continua útil se esta API cair: tudo que vem daqui é complemento.

**O contexto completo do projeto** (o que é a comunidade, quem usa, regras de conteúdo, planilha, decisões) está no repositório do site, `tecnologias-no-diabetes`:
- `AGENTS.md`: comece por ele;
- `docs/contexto/arquitetura.md`: seção do backend e do Supabase;
- `docs/contexto/decisoes.md`: o que já foi decidido.

## Regras
- **Não guardar IP nem dados pessoais.** Contadores são só totais (tabela `contadores`); votos do FAQ não registram quem votou. O IP só é usado em memória pelo `express-rate-limit`.
- Nunca colocar chaves, tokens ou senhas em arquivos. Ficam no `.env` local (fora do git), nos secrets do Northflank e do GitHub.
- Mudanças no banco são arquivos `.sql` em `docs/`, rodados pelo Rafael no editor SQL do Supabase: primeiro no projeto de desenvolvimento, depois no de produção. Os scripts devem poder rodar mais de uma vez sem duplicar nem zerar dados.
- As tabelas novas (`contadores`, `faq_feedback`) têm RLS ligado e são acessadas por funções `SECURITY DEFINER`; a chave usada aqui é a anônima.
- Não mudar contrato de rota sem mudar o site junto: o JS do site chama estas rotas.
- Arquivos com quebra de linha CRLF (o site usa LF).
- Responder e escrever comentários em português do Brasil.

## Estrutura
| Arquivo | O que faz |
| --- | --- |
| `index.js` | Express 5: CORS, limites por IP, rotas |
| `controllers/` | `viewsController` (acessos), `quizController`, `faqController`, `proxyController`, `nightscoutTesterController`, `nightscoutViewerController`, `assistenteController` |
| `assistente/` | Assistente com IA: `busca.js` (BM25 no conteúdo do site, com correção de erros de digitação ("xdrop" → xdrip, "jugluco" → juggluco, "livre" → Libre, "simbionic" → Sibionics) e app oficial primeiro: sem Juggluco/xDrip/Zukka/AndroidAPS na pergunta, as páginas desses apps contam 35%; aparelho citado (nomes da aba Grupos) no título vale 50% a mais), `regras.js` (instruções, respostas fixas, conferência da resposta), `modelos.js` (Gemma na Cloudflare, gpt-oss-120b no Groq, cota de neurons), `responder.js` (o caminho de uma pergunta), `registro.js` (o que é guardado de cada pergunta, já limpo), `conteudo.js` (baixa e atualiza o conteúdo), `turnstile.js`, `perguntas.json` e `testarRespostas.js` (teste com os modelos de verdade) |
| `test/` | Testes (`node --test`), sem chamar serviços de fora |
| `queries.js` | Chamadas ao Supabase |
| `supabaseClient.js` | Cliente do Supabase (`SUPABASE_URL` decide se é desenvolvimento ou produção) |
| `utils.js` | Validação do `x-api-key` e utilitários |
| `preventIdleScript.js`, `keep-alive.js` | Consulta diária para o Supabase grátis não pausar |
| `docs/*.sql` | Scripts do banco (`contadores.sql`, `faq_feedback.sql`, `limpeza.sql`, `quiz_categorias.sql`, `assistente.sql`, `assistente_registro.sql`) |
| `Dockerfile` | Imagem usada no Northflank (Node 20, `npm start`) |

## Rotas
| Rota | Uso |
| --- | --- |
| `GET /`, `GET /healthcheck` | Saúde |
| `GET /api/dailyViews`, `/api/monthlyViews`, `/api/totalViews` | Contador do rodapé |
| `POST /api/incrementViews` | Soma uma visita (1 a cada 2 min por IP) |
| `POST /api/quiz/start-quiz`, `POST /api/quiz/submit`, `GET /api/quiz/ranking`, `GET /api/quiz/view-sessions` | Quiz (perguntas criptografadas no build do site com a mesma chave). Dois quizzes: `start-quiz` recebe `category` (`diabetes` ou `tecnologias`; sem ela, `diabetes`), a categoria fica na sessão e vai para o ranking no `submit`. `ranking?categorias=1` devolve `{ categorias: { diabetes: {daily, monthly}, tecnologias: {...} } }`; sem o parâmetro, o formato antigo |
| `POST /api/faq/feedback` | Voto Sim/Não de uma dúvida |
| `GET /api/faq/feedback` | Totais para o build do site gravar na coluna M da aba FAQ. Fica antes do CORS (chamada servidor a servidor) e exige o token "FAQ Feedback" da tabela `authenticator` no cabeçalho `Authorization` |
| `POST /api/assistente` | Assistente com IA. Recebe `{ pergunta, token \| passe, anteriores?, ultimaResposta?, geral?, conversa? }` (1 a 300 caracteres: "1" pode responder a uma pergunta de volta; `token` do Turnstile ou `passe` recebido antes; `anteriores`: até 5 perguntas anteriores da conversa, só as perguntas (a busca usa as 3 mais recentes); `ultimaResposta`: `{ texto, pedeContexto }` da última resposta mostrada, até 1.500 caracteres, não é guardada; `conversa`: número aleatório criado pelo site a cada conversa, vai só para o registro; `geral: true`: a pessoa tocou em "Ver uma resposta geral") e devolve `{ texto, links: [{titulo, url}], grupo: {titulo, url} \| null, origem: 'fixa' \| 'ia' \| 'guiado', modelo?, categoria?, pedeContexto?, podeGeral?, geral?, passe?, registro }`. `podeGeral: true`: a IA não citou página do site (fora de bomba, insulina, alarmes, AndroidAPS e tratamento), e o site oferece a resposta geral; com `geral: true`, a IA responde sem os trechos, com as instruções `SYSTEM_PROMPT_GERAL` e conferência a mais, e a resposta volta com `geral: true` e `categoria: 'conhecimento_geral'` (ou `'geral_sem_resposta'` quando não há resposta geral). `pedeContexto: true` (com `categoria: 'pedir_contexto'`): a resposta é uma pergunta de volta, porque falta saber o aparelho, o app ou onde o erro aparece; vem de um texto pronto (código de erro sem dizer onde, que o site não explica) ou da IA (que marca com "PERGUNTA:"); as opções vêm em lista e o site as mostra como botões. No máximo uma pergunta de volta seguida: se `ultimaResposta.pedeContexto` é true, a IA recebe a regra de não perguntar de novo, e "1", "a segunda" ou "opção 3" viram o texto da opção (`escolherOpcao`). O `passe` (`{ valor, expiraEm }`, `assistente/passe.js`) vem depois de passar pelo Turnstile e vale 30 min / 30 perguntas no mesmo IP; com ele o site não pede o "não sou um robô" de novo. Os passes ficam na memória: reiniciou o serviço, o site volta ao Turnstile. 400 pergunta inválida, 403 origem ou Turnstile, 429 mais de 10 perguntas em 10 min por IP, 503 sem o conteúdo do site. O histórico da conversa fica só na página do site. O backend guarda cada pergunta já limpa (sem e-mail, link e números longos; sem o texto em emergência e dose) e a resposta que a pessoa viu (mesma limpeza, mas mantém os links de tecnologiasnodiabetes.com.br; até 4.000 caracteres), sem IP e sem as anteriores (as perguntas da mesma conversa se ligam pelo número `conversa`), por 90 dias (`assistente/registro.js`, tabela `assistente_perguntas`); `registro` é o número aleatório dessa linha, para o voto |
| `POST /api/assistente/feedback` | "Isso ajudou?" do assistente: `{ ajudou: true \| false, registro? }`. Soma no contador e, com o `registro`, marca o voto na pergunta guardada |
| `GET /api/proxy` | Proxy para o "Testar meu Nightscout" e as "Glicemias em tabela" quando o Nightscout da pessoa recusa CORS. Só abre http(s) em endereços públicos (os internos, só em `NODE_ENV=development`), com limite de 55 s e 20 MB. Em erro, o cabeçalho `X-Proxy-Error-Type` diz o motivo: `host-unresolved` (422), `upstream-unreachable` ou `proxy-error` (502) |
| `GET/POST /api/nightscoutTesterUses`, `/api/incrementNightscoutTesterUses` | Contador de usos do testador |
| `GET/POST /api/nightscoutViewerUses`, `/api/incrementNightscoutViewerUses` | Contador de usos das glicemias em tabela |

CORS aceita `tecnologiasnodiabetes.com.br` (e subdomínios) e as prévias `*--diabetesdm1.netlify.app`; em `NODE_ENV=development`, também `localhost` e `127.0.0.1`.

## Variáveis de ambiente
`PORT`, `NODE_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_URL_PROD`, `SUPABASE_ANON_KEY_PROD` (só o keep-alive), `SECRET_API_KEY` (cabeçalho `x-api-key` do site), `SECRET_KEY_QUIZ` (precisa ser igual à usada no build do site).

Assistente: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (token "Workers AI", só leitura e uso do Workers AI), `GROQ_API_KEY`, `TURNSTILE_SECRET` (sem ela, o Turnstile é pulado só em `NODE_ENV=development`), `ASSISTENTE_CONTEUDO_URL` (opcional; padrão `https://tecnologiasnodiabetes.com.br/assistente-corpus.json`; aceita um caminho de arquivo local, ex.: `../tecnologias-no-diabetes/dist/assistente-corpus.json`), `ASSISTENTE_RESPOSTA_GERAL` (opcional; `0` desliga o botão "Ver uma resposta geral"; sem ela, fica ligado).

## Workflows
- `keep-supabase-active.yml`: todo dia às 9h UTC roda `keep-alive.js`.
- `cleanup-devicestatus.yml`: de hora em hora mantém só os 3 últimos documentos da coleção `devicestatus` de um MongoDB (secret `MONGODB_URI`). Não faz parte do site.

## Assistente com IA
Guia completo (testes dos modelos, regras, decisões): `docs/contexto/assistente-ia.md` no repositório do site.
- Caminho de cada pergunta: resposta fixa (emergência, dose, prazo do sensor, compra/SUS, avisos do AndroidAPS, política) → busca dos 5 trechos mais parecidos → Gemma 4 (Cloudflare) → gpt-oss-120b (Groq) → modo guiado (só os links). Qualquer falha de um modelo pula para o próximo, sem esperar.
- Resposta com "extensão"/"reset", preço/venda/SUS ou cara de dose é descartada; link que não existe no conteúdo sai do texto.
- Cota da Cloudflare: o gasto de neurons do dia fica na memória e para em 9.000 (o grátis é 10.000 por dia, UTC). Modelo com 401/403/404/410 fica de fora por 1 hora; com 429, pelo tempo do `retry-after`.
- O conteúdo (`assistente-corpus.json`) é gerado no build do site e baixado ao iniciar; depois, o backend confere de 30 em 30 minutos se mudou (ETag do Netlify: sem mudança, resposta 304 sem o arquivo). Sem ele, a rota responde 503.
- Contadores: `assistente_perguntas`, `assistente_fixa`, `assistente_ia_cloudflare`, `assistente_ia_groq`, `assistente_guiado`, `assistente_ajudou_sim`, `assistente_ajudou_nao` (criados por `docs/assistente.sql`).
- Registro de uso e cotas: `docs/assistente_registro.sql` cria a tabela `assistente_perguntas` e as consultas `assistente_cota_hoje` (quanto resta hoje, em %), `assistente_uso_por_dia`, `assistente_duvidas_frequentes`, `assistente_paginas_mais_usadas`, `assistente_para_melhorar` e `assistente_conversas` (cada conversa numa linha, pela coluna `conversa`). Ficam fechadas para a API: veja no painel do Supabase (Table Editor ou SQL Editor). Ao ligar, o backend retoma o gasto de neurons do dia guardado ali. Nos testes, injete `contar`, `registrar`, `votar` e `lerNeuronsHoje` em `criarAssistente`: o cliente do Supabase lê o `.env` e chamaria o banco de verdade.
- Para mexer nas respostas fixas ou nas instruções: rode `npm test` e acrescente casos em `test/assistente/regras.test.js`. Os textos fixos são revisados por um admin.

## Rodar
```
npm install
npm start
npm test                       # testes, sem chamar serviços de fora
npm run assistente:teste       # 45 perguntas com os modelos de verdade (usa as chaves do .env); relatório em temp/assistente/
```
Precisa de um `.env` com as variáveis acima, apontando para o projeto de desenvolvimento do Supabase.
