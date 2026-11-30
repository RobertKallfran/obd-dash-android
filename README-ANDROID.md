# OBD Dash para Android

O mesmo painel do computador (mesma tela, 50 sensores, falhas com explicação, consumo, aba Extras, gravação em CSV), rodando **dentro do celular**, sem notebook e sem servidor. O motor que antes era Python foi reescrito em JavaScript e fala com o adaptador **ELM327 por Bluetooth clássico**.

Feito por Robert Kallfran. Não foi testado em carro real nem com adaptador real; os testes usam um adaptador simulado (veja no fim).

## O que tem e o que não tem

| Tem | Não tem (de propósito) |
|---|---|
| Simulação e carro real (Bluetooth) | Testes de atuador (ventoinha, bomba): só no programa do computador |
| 50 sensores em guias, gráfico, consumo | QR code / acesso por rede (não faz sentido no celular) |
| Ler/apagar códigos de falha e histórico | |
| Prontidão para inspeção, alertas, cronômetro 0–100, HUD, relatório | |
| Gravação em CSV e botão de compartilhar | |

## Como gerar o APK (uma vez, sem instalar nada no computador)

O APK é compilado pelo GitHub (grátis). Você só precisa de uma conta.

1. Crie uma conta em github.com e um **repositório novo** (botão *New*), por exemplo `obd-dash-android`, **privado ou público**.
2. Descompacte o zip `obd-dash-android.zip`. Dentro do repositório, clique em **Add file > Upload files** e arraste **todo o conteúdo da pasta** (as pastas `engine`, `frontend`, `tests`, `tools`, `assets`, `.github` e os arquivos soltos). Clique em **Commit changes**.
   - Se a pasta `.github` não subir (pastas com ponto às vezes ficam de fora), crie o arquivo na mão: **Add file > Create new file**, digite o nome `.github/workflows/android.yml` e cole o conteúdo do arquivo `android.yml` do zip.
3. Abra a aba **Actions**. Se pedir, clique em *I understand my workflows, enable them*. O trabalho **Gerar APK do OBD Dash** começa sozinho; se não começar, abra-o e clique em **Run workflow**.
4. Espere uns 8 a 15 minutos. Quando ficar com o ✔ verde, clique na execução e, no fim da página, em **Artifacts**, baixe **obd-dash-apk** (um zip com o `app-debug.apk`).
5. Se ficar com ✖ vermelho: abra a execução, clique no passo que falhou e **copie o texto do erro** para mim. É normal precisar de um ajuste na primeira vez, porque o APK não pôde ser compilado no ambiente em que fiz o projeto.

## Instalar no Galaxy A54

1. Passe o `app-debug.apk` para o celular (WhatsApp para você mesmo, e-mail, Google Drive ou cabo).
2. Toque no arquivo. O Android vai pedir para permitir **instalar apps desta fonte**: permita só para o app que você usou para abrir o arquivo.
3. Se aparecer o aviso do **Play Protect** ("app não verificado"), toque em *Mais detalhes > Instalar mesmo assim*. É normal: o app é seu e não está na loja.
4. Abra o **OBD Dash**. Ele abre em simulação.

## Conectar ao carro

1. Plugue o adaptador na tomada OBD e ligue a ignição. Espere a **luz azul** (só vermelha = sem conexão).
2. **Pareie** o adaptador no Android: Configurações > Conexões > Bluetooth, toque em *OBDII* (ou V-LINK etc.), senha **1234** ou **0000**.
3. Desconecte o adaptador de qualquer outro aparelho (o Bluetooth clássico só aceita um por vez) e feche outros apps OBD.
4. No OBD Dash: aba **Conexão** > *Carro real* > **Atualizar** (leva uns 12 s e o Android pede permissão de Bluetooth/dispositivos próximos: aceite) > escolha o adaptador > **Conectar**.
5. Se o adaptador não aparecer na lista, digite o endereço dele (aparece nos detalhes do aparelho em Configurações > Bluetooth, parecido com `66:1E:11:AB:CD:EF`) no campo "Ou digite o endereço".

Dicas: mantenha o app aberto durante o uso (a tela fica acesa sozinha enquanto conectado). A leitura para se o Android fechar o app em segundo plano.

## Gravações e relatório

O CSV fica guardado no app. Na aba **Gravar**, toque em **Atualizar lista** e depois no nome do arquivo: abre a folha de compartilhar do Android (WhatsApp, Drive, e-mail...). O relatório (aba Extras) também usa o compartilhar.

## Seus logotipos de marca

Coloque os arquivos na pasta `frontend/logos/` **antes** de subir para o GitHub (mesma regra do programa do computador: `Fiat.png`, `Alfa Romeo-logo.svg`...). Eles vão dentro do APK.

## Atualizar o painel depois

Quando o programa do computador mudar: copie a nova pasta `frontend` para este projeto, rode `python tools/export_data.py CAMINHO/obd-palio engine/data.js` (regenera os dados e fórmulas) e suba os arquivos alterados para o GitHub. O APK novo sai sozinho.

## Como foi testado

- `npm test` (roda também no GitHub antes de compilar): 7 testes. Simulação completa pela API, carro real contra um **ELM327 falso** (conexão, leitura, códigos de falha, prontidão, identificação, erros em português), e **igualdade com o Python**: consumo (60 casos) e as fórmulas dos 50 sensores dão o mesmo resultado.
- Painel completo no Chromium em tamanho de celular com o plugin Bluetooth falso: simulação, lista de adaptadores, conexão, leitura, códigos de falha, prontidão, gravação CSV e compartilhar.
- **Não testado:** compilação do APK, instalação no A54, Bluetooth e adaptador reais, carro real.


## HUD do app: cores e marcha
- A barra e o número de rotação mudam de cor por faixa (azul, verde, verde-limão, amarelo, laranja, vermelho; pisca acima de 6000 rpm).
- A marcha é **estimada** pela relação rpm ÷ velocidade. O pontinho amarelo pisca durante a troca (embreagem/queda brusca de rotação). Aparece ▲ subir (acima de 4200 rpm) ou ▼ reduzir (abaixo de 1300 rpm).
- Os valores iniciais são típicos de um popular de 5 marchas. Toque no número da marcha e escolha a marcha real para calibrar; o app aprende e guarda no celular. O botão ↺ volta ao padrão.
