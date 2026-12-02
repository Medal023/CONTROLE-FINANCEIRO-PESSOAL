# Controle Financeiro Pessoal — publicação no GitHub Pages

Este pacote é do **Controle Financeiro Pessoal**, um projeto separado do repositório IronFinance. Ele inclui a aplicação e um GitHub Actions workflow que compila e publica a pasta `dist` automaticamente quando houver um push para `main`.

## Criar o repositório

1. No GitHub, crie um repositório novo chamado `controle-financeiro-pessoal`. Não use o repositório IronFinance: ele já publica outro app na raiz do GitHub Pages.
2. Extraia este ZIP e envie **todo o conteúdo que está dentro da pasta** para a raiz do repositório. Confira que `package.json`, `package-lock.json`, `build.mjs`, `dist/` e `.github/` aparecem na raiz. Não envie `node_modules`.
3. No repositório, abra **Settings → Pages** e escolha **GitHub Actions** em **Build and deployment → Source**.
4. Abra **Actions** e confira o workflow **Publicar Controle Financeiro Pessoal**. O primeiro push para `main` inicia o build e publicação; depois, cada novo push publica a versão atualizada.
5. Quando o GitHub concluir, a URL será exibida em **Settings → Pages**. Para o nome de repositório sugerido, ela costuma ser `https://medal023.github.io/controle-financeiro-pessoal/`. Use a URL que o GitHub mostrar como a definitiva.

## Configurar confirmação e recuperação de senha

No projeto Supabase usado pelo painel, abra **Authentication → URL Configuration**. Depois que a URL do GitHub Pages for criada:

- Defina **Site URL** com a URL exata do painel, incluindo `/` ao final.
- Adicione essa mesma URL em **Redirect URLs**.
- Se o nome do repositório ou domínio for diferente, use a URL efetiva exibida em Settings → Pages.

O código deste pacote direciona confirmação de conta e recuperação de senha para a pasta do site, inclusive no endereço com subcaminho do GitHub Pages.

## Configuração e proteção dos dados

A integração atual aponta para o Supabase configurado em `dist/supabase-config.js`. A URL do projeto e a chave `sb_publishable_...` são usadas pelo navegador e ficam visíveis no site publicado; isso é esperado. A proteção dos registros depende das políticas RLS já configuradas no banco. **Nunca** substitua a chave publicável por `service_role` ou `sb_secret_`, nem inclua senha administrativa no frontend.

O workflow só publica os arquivos estáticos do painel. Login, confirmação por e-mail, sincronização e armazenamento continuam dependendo do projeto Supabase e de suas configurações. O GitHub Pages não precisa de computador ou servidor local ligado.

## Banco de dados (opcional)

O Supabase usado pelo site já possui a tabela `public.controle_financeiro_ledgers`, com RLS por usuário. O arquivo `supabase/migrations/20261202000000_create_controle_financeiro_ledgers.sql` documenta a criação dessa tabela para uma instalação nova. **Não execute essa migração no projeto atual**: ela já foi aplicada.

## Atualizar o painel

Edite os arquivos no repositório e envie as alterações para a branch `main`. O GitHub Actions compila e publica a nova versão automaticamente. Acompanhe o resultado em **Actions**; uma execução verde indica build e publicação concluídos.
