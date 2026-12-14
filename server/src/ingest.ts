/**
 * Loads the raw Kaggle CSVs into a local DuckDB file with analysis-ready tables.
 *
 * Notes on the source data:
 * - Preorder_Units in 18_daily_preorders reconciles with the transaction file (6,993,209 units).
 * - Generated_Transaction_Units and Gross_Revenue_USD repeat a country-day total on every row,
 *   so they are de-duplicated into `country_day` instead of being summed per row.
 */
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DATASET_DIR, DB_PATH, Db } from './db.ts';

export async function ingest(): Promise<void> {
  const f = (name: string) => {
    const p = join(DATASET_DIR, name);
    if (!existsSync(p)) throw new Error(`Missing ${p}. Download the dataset with kagglehub or set DATASET_DIR.`);
    return p.replaceAll("'", "''");
  };
  const tmp = DB_PATH + '.tmp';
  rmSync(tmp, { force: true });
  const db = new Db(tmp, false);
  const t0 = Date.now();
  const step = async (label: string, sql: string) => {
    const s = Date.now();
    await db.exec(sql);
    console.log(`  ✓ ${label} (${((Date.now() - s) / 1000).toFixed(1)}s)`);
  };
  console.log(`Ingesting from ${DATASET_DIR}`);
  const csv = (name: string) => `read_csv('${f(name)}', header=true, auto_detect=true)`;

  await step('regions & countries', `
    CREATE TABLE countries AS
    SELECT m.ISO3 AS iso3, m.Country_Name AS name, r.Region_Name AS region,
           m.Population AS population, m.Estimated_Gamers AS gamers,
           m.Console_Penetration_Pct AS console_pct, m.Internet_Penetration_Pct AS internet_pct,
           m.VAT_Rate_Pct AS vat_pct, m.Estimated_Preorder_Potential AS potential,
           m.Preorder_Potential_Category AS potential_cat, m.Market_Size_Category AS size_cat
    FROM ${csv('14_country_market_metrics.csv')} m JOIN ${csv('01_regions.csv')} r USING (Region_ID);`);

  await step('pricing', `
    CREATE TABLE pricing AS
    SELECT c.ISO3 AS iso3, p.Country_Name AS name, p.Region AS region, p.Edition_Name AS edition,
           p.Final_Price_USD AS final_price, p.VAT_Amount_USD AS vat_amount
    FROM ${csv('12_regional_pricing.csv')} p JOIN ${csv('02_countries.csv')} c USING (Country_ID);`);

  await step('dimensions', `
    CREATE TABLE retailers AS SELECT Retailer_Name AS name, Retailer_Type AS type, Sales_Channel AS sales_channel FROM ${csv('07_retailers.csv')};
    CREATE TABLE channels AS SELECT Channel_Name AS name, Channel_Type AS type FROM ${csv('09_preorder_channels.csv')};
    CREATE TABLE campaigns AS SELECT Campaign_Name AS name, Campaign_Type AS type, CAST(Start_Date AS DATE) AS start_date,
           CAST(End_Date AS DATE) AS end_date, Campaign_Intensity AS intensity, Estimated_Reach AS reach,
           Engagement_Rate_Pct AS engagement_pct FROM ${csv('10_marketing_campaigns.csv')};
    CREATE TABLE events AS SELECT Event_Name AS name, Event_Type AS type, CAST(Event_Date AS DATE) AS date,
           Estimated_Attention_Index AS attention, Preorder_Impact_Multiplier AS impact FROM ${csv('11_release_events.csv')};
    CREATE TABLE windows AS SELECT Window_Name AS name, CAST(Start_Date AS DATE) AS start_date, CAST(End_Date AS DATE) AS end_date,
           Demand_Phase AS phase FROM ${csv('13_preorder_windows.csv')};`);

  await step('daily preorders (2.5M rows)', `
    CREATE TABLE daily AS
    SELECT CAST(d.Date AS DATE) AS date, d.ISO3 AS iso3, c.region, d.Platform_Name AS platform, d.Edition_Name AS edition,
           d.Retailer_Name AS retailer, d.Channel_Name AS channel, d.Window_Name AS window_name, d.Day_of_Week AS dow,
           d.Preorder_Units AS units, d.Transaction_Count AS txns,
           d.Preorder_Units * d.Final_Price_USD AS revenue,
           d.Preorder_Units * d.Cancellation_Rate_Pct / 100 AS cancelled,
           d.Preorder_Units * d.Final_Price_USD * d.VAT_Rate_Pct / (100 + d.VAT_Rate_Pct) AS vat
    FROM read_csv('${f('18_daily_preorders.csv')}', header=true, auto_detect=true, sample_size=-1) d
    JOIN countries c ON c.iso3 = d.ISO3
    ORDER BY date;`);

  await step('country-day targets', `
    CREATE TABLE country_day AS
    SELECT CAST(Date AS DATE) AS date, ISO3 AS iso3, any_value(Daily_Preorder_Target) AS target,
           any_value(Generated_Transaction_Units) AS generated
    FROM read_csv('${f('18_daily_preorders.csv')}', header=true, auto_detect=true, sample_size=-1)
    GROUP BY ALL;
    ALTER TABLE country_day ADD COLUMN region VARCHAR;
    UPDATE country_day SET region = c.region FROM countries c WHERE c.iso3 = country_day.iso3;`);

  await step('transactions (2.6M rows)', `
    CREATE TABLE txns AS
    SELECT CAST(t.Transaction_Date AS DATE) AS date, hour(CAST(t.Transaction_Timestamp AS TIMESTAMP)) AS hour,
           t.ISO3 AS iso3, c.region, t.Platform_Name AS platform, t.Edition_Name AS edition,
           t.Retailer_Name AS retailer, t.Channel_Name AS channel, t.Preorder_Units AS units
    FROM ${csv('17_preorder_transactions.csv')} t JOIN countries c ON c.iso3 = t.ISO3;`);

  const [check] = await db.all<{ units: number; rows: number }>('SELECT sum(units) AS units, count(*) AS rows FROM daily');
  console.log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s · ${check.rows.toLocaleString()} daily rows · ${check.units.toLocaleString()} units`);
  await db.exec('CHECKPOINT');
  await db.close();
  // Swap the finished file into place so a running server never sees a half-built database.
  rmSync(DB_PATH, { force: true });
  rmSync(DB_PATH + '.wal', { force: true });
  renameSync(tmp, DB_PATH);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  ingest().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
