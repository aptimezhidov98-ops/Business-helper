import {stockSummary,type StockLedger,type StockLedgerV5} from '../packages/domain/src/stock.ts';
export function v1Ledger(ledger:StockLedgerV5):StockLedger{
 const result=ledger as StockLedger;stockSummary(result);return result;
}
