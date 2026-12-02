import { Prisma } from '../../generated/prisma/client.js';

type Money = string | null;
const D = (v: string | number) => new Prisma.Decimal(v);
/** One position: `value` null = no quote. Gain as a fraction (0.1 = 10%), like /reserves/fx/summary. */
function side(paid: Prisma.Decimal, value: Prisma.Decimal | null) {
  const gain = value && value.minus(paid);
  return {
    paidBrl: paid.toFixed(2), valueBrl: value?.toFixed(2) ?? null, gainBrl: gain?.toFixed(2) ?? null,
    gainPct: gain && paid.gt(0) ? gain.div(paid).toDecimalPlaces(4).toNumber() : null,
  };
}

/**
 * BTC + euro as one position, from GET /btc/summary and GET /reserves/fx/summary.
 * BTC bought without `brlPaid` has no cost: it enters both "paid" and "value" at today's quote (`neutralBrl`),
 * so it shows in the total and adds nothing to the gain. Without a quote for something held, the value is null.
 */
export function portfolioSummary(
  btc: { totalSats: number; paidBrl: Money; pricedValueBrl: Money; valueBrl: Money; stale: boolean },
  fx: { eurBalance: string; brlPaid: string; valueBrl: Money; stale: boolean },
) {
  const neutral = btc.valueBrl === null ? null : D(btc.valueBrl).minus(btc.pricedValueBrl ?? 0);
  const btcSide = side(D(btc.paidBrl ?? 0).plus(neutral ?? 0), btc.totalSats > 0 && btc.valueBrl === null ? null : D(btc.valueBrl ?? 0));
  const eurSide = side(D(fx.brlPaid), D(fx.eurBalance).gt(0) && fx.valueBrl === null ? null : D(fx.valueBrl ?? 0));
  const total = side(
    D(btcSide.paidBrl).plus(eurSide.paidBrl),
    btcSide.valueBrl === null || eurSide.valueBrl === null ? null : D(btcSide.valueBrl).plus(eurSide.valueBrl),
  );
  return {
    ...total,
    neutralBrl: neutral?.toFixed(2) ?? null,
    stale: (btc.totalSats > 0 && btc.stale) || (D(fx.eurBalance).gt(0) && fx.stale),
    btc: { ...btcSide, sats: btc.totalSats },
    eur: { ...eurSide, eur: fx.eurBalance },
  };
}
