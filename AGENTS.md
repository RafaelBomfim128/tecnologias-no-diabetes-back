# Backend do Tecnologias no Diabetes

API do site [tecnologiasnodiabetes.com.br](https://tecnologiasnodiabetes.com.br): contadores de acesso, quiz, votos do "Isso ajudou?" do FAQ e proxy do Nightscout. O site é estático e continua útil se esta API cair: tudo que vem daqui é complemento.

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
| `controllers/` | `viewsController` (acessos), `quizController`, `faqController`, `proxyController`, `nightscoutTesterController`, `nightscoutViewerController` |
| `queries.js` | Chamadas ao Supabase |
| `supabaseClient.js` | Cliente do Supabase (`SUPABASE_URL` decide se é desenvolvimento ou produção) |
| `utils.js` | Validação do `x-api-key` e utilitários |
| `preventIdleScript.js`, `keep-alive.js` | Consulta diária para o Supabase grátis não pausar |
| `docs/*.sql` | Scripts do banco (`contadores.sql`, `faq_feedback.sql`, `limpeza.sql`, `quiz_categorias.sql`) |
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
| `GET /api/proxy` | Proxy para o "Testar meu Nightscout" quando o site da pessoa recusa CORS |
| `GET/POST /api/nightscoutTesterUses`, `/api/incrementNightscoutTesterUses` | Contador de usos do testador |
| `GET/POST /api/nightscoutViewerUses`, `/api/incrementNightscoutViewerUses` | Contador de usos das glicemias em tabela |

CORS aceita `tecnologiasnodiabetes.com.br` (e subdomínios) e as prévias `*--diabetesdm1.netlify.app`; em `NODE_ENV=development`, também `localhost` e `127.0.0.1`.

## Variáveis de ambiente
`PORT`, `NODE_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_URL_PROD`, `SUPABASE_ANON_KEY_PROD` (só o keep-alive), `SECRET_API_KEY` (cabeçalho `x-api-key` do site), `SECRET_KEY_QUIZ` (precisa ser igual à usada no build do site).

## Workflows
- `keep-supabase-active.yml`: todo dia às 9h UTC roda `keep-alive.js`.
- `cleanup-devicestatus.yml`: de hora em hora mantém só os 3 últimos documentos da coleção `devicestatus` de um MongoDB (secret `MONGODB_URI`). Não faz parte do site.

## Rodar
```
npm install
npm start
```
Precisa de um `.env` com as variáveis acima, apontando para o projeto de desenvolvimento do Supabase.
