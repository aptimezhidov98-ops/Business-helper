import {stockSummary,type StockLedger,type StockLedgerV3} from '../packages/domain/src/stock.ts';
export function v1Ledger(ledger:StockLedgerV3):StockLedger{
 const result=ledger as StockLedger;stockSummary(result);return result;
}
