# Virada do Stripe para o modo real

Roteiro do operador. Nada aqui cobra um cliente; o primeiro valor real só entra no passo 7. Chaves são
coladas pelo dono em `C:/dev/Servora-secrets/stripe-live.env`, nunca impressas nem commitadas.

## Como fica protegido

- **Produção com chave de teste:** o checkout fica desligado, porque qualquer pessoa pode se cadastrar
  e um cartão de teste ativaria um plano de graça. Só liga com o segredo `STRIPE_TEST_ENABLED=true`
  (para ensaio, e desligar depois).
- **Produção com chave real:** o checkout só liga com `STRIPE_LIVE_ENABLED=true`.
- **Webhook:** além da assinatura, recusa evento de outro modo (`livemode`) com 400 `wrong_mode`.
- **`setup-catalog.mjs`:** recusa chave real sem `--live` e `DQ_STRIPE_CONFIRM=live:<conta>`.
- **Banco (0050):** falha de pagamento dá 7 dias de carência que terminam; evento de outra assinatura
  ou de uma assinatura já cancelada não altera a atual.

## Antes (dono)

1. Confirmar com o suporte do Stripe que a conta brasileira cobra **assinatura em USD** de cartões
   dos EUA, e como é o recebimento em BRL. A documentação pública não confirma isso.
2. Painel do Stripe, modo real:
   - conta ativada, dados e conta bancária completos;
   - Dados públicos: nome `FW AI Solutions`, e-mail `support@dinequora.com`, site
     `https://dinequora.com`, descrição na fatura `DINEQUORA`. Não mostrar a razão social;
   - Branding: logo e cor;
   - Billing → Assinaturas e e-mails → **cobranças que falham**: novas tentativas por no máximo 7 dias
     e, no fim, **cancelar a assinatura**. É o que encerra a cobrança de quem não paga;
   - E-mails ao cliente: pagamento aprovado, fatura finalizada, pagamento que falhou, cartão vencendo.
3. Contador e advogado: imposto na exportação de serviço, sales tax e lei dos Termos. O Stripe Tax está
   desligado e os preços não incluem imposto.
4. Colar em `stripe-live.env`: `STRIPE_SECRET_KEY=sk_live_...` (chave própria da Dinequora).

## Virada (operador, com autorização)

Horário calmo. Tudo do commit publicado em produção; migrações até a 0050.

1. `node --env-file=.../stripe-live.env scripts/stripe/preflight.mjs --expect live` — a conta precisa
   passar. Preços, portal e webhook ainda aparecem como faltando.
2. Catálogo, portal e webhook (cria objetos, não cobra):
   `DQ_STRIPE_CONFIRM=live:<acct> node --env-file=.../stripe-live.env scripts/stripe/setup-catalog.mjs
--live --webhook-url https://app.dinequora.com/api/public/stripe-webhook --secret-out
.../stripe-live.env`
3. Repetir o preflight com `--webhook-url`: precisa dar `PASS (live)`.
4. Backup das tabelas de cobrança e depois `scripts/stripe/clear-test-billing.sql`: primeiro sem
   `confirm` (simulação), conferir a lista, depois com `-v confirm=clear-test-billing`. Organizações que
   pagaram com cartão de teste ficam **canceladas**. Precisa vir antes do passo 5.
5. Segredos no Worker, os três de uma vez, com o checkout ainda **desligado**:
   `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` e `STRIPE_LIVE_ENABLED=false`.
   Conferir: POST sem assinatura no webhook → 400.
6. `STRIPE_LIVE_ENABLED=true`. Conferir na tela de cobrança que os planos aparecem.
7. **Prova real (dono):** comprar o Starter mensal com um cartão próprio (US$ 69 + US$ 149), conferir
   assinatura ativa, e-mail e recibo; depois cancelar e reembolsar no painel. O cancelamento do painel
   chega pelo webhook.
8. Primeiras 48 horas: olhar Stripe → Webhooks (entregas com erro) e os logs do Worker.

## Voltar atrás

- **Parar vendas novas:** `STRIPE_LIVE_ENABLED=false`. Checkout, portal e trocas de plano ficam
  desligados. O webhook **continua** recebendo: quem já paga segue atualizado.
- Não voltar para chaves de teste depois que existir cliente real: as assinaturas deles não existem lá.
- Código: redeploy do release anterior. A 0050 é compatível com o código anterior.

## Fora deste roteiro

Reembolso e contestação (`charge.refunded`, `charge.dispute.*`) são tratados no painel do Stripe; o app
não muda nada sozinho nesses casos.
