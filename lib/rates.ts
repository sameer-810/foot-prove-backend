import type { PoolClient } from "pg";
import catalog from "./factors.json";
export async function applicable(
  db: PoolClient,
  start: string,
  fuel: string,
  unit: string,
) {
  const year = Number(start.slice(0, 4));
  // The newest published edition is usually last year's until this year's
  // comes out, so fall back to the closest earlier edition when this exact
  // year is not yet published.
  const builtin = catalog
    .filter((r) => r.year <= year && r.fuel === fuel && r.unit === unit)
    .reduce<(typeof catalog)[number] | undefined>(
      (best, r) => (!best || r.year > best.year ? r : best),
      undefined,
    );
  const rate = (
    await db.query(
      "select id,kg,name from fp2.effective_rates r where exists(select 1 from fp2.rate_periods t where t.id=split_part(r.id,':',1) and (t.ends is null or t.ends>=$1::date)) and starts<=$1::date and fuel=$2 and unit=$3 and ($4::date is null or starts>=$4::date) order by starts desc,published desc limit 1",
      [start, fuel, unit, builtin ? builtin.year + "-01-01" : null],
    )
  ).rows[0];
  if (rate)
    return {
      id: rate.id as string,
      kg: Number(rate.kg),
      name: rate.name + " · " + fuel,
      fuel,
      unit,
    };
  if (builtin)
    return {
      ...builtin,
      name: "UK " + builtin.year + " · " + fuel + " · " + builtin.id,
    };
}
