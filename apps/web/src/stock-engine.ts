/** Runtime stock readers/writers use V5; an unenabled ledger retains V4 bytes. */
import {stockSummaryV5,stockCostEvidenceForV5,applyStockCommandV5,stockLedgerExpiryDayV5,stockLedgerCostMethodV5,stockReturnLotsV5,stockPlanningFactsAtV5,stockCommandFingerprintV5,type StockCommandV5,type StockLedgerV5,type StockBalancePoint} from '../../../packages/domain/src/stock.ts';
import type {StockLocation} from '../../../packages/domain/src/stock-locations.ts';
export const stockSummary=(ledger:StockLedgerV5,day?:string,places:readonly StockLocation[]=[])=>stockSummaryV5(ledger,places,day);
export const stockCostEvidence=(ledger:StockLedgerV5,command:StockCommandV5,actual?:number|null,places:readonly StockLocation[]=[])=>stockCostEvidenceForV5(ledger,command,places,actual);
export const applyStockCommand=applyStockCommandV5,stockLedgerExpiryDay=stockLedgerExpiryDayV5,stockLedgerCostMethod=stockLedgerCostMethodV5,stockCommandFingerprint=stockCommandFingerprintV5;
export const stockReturnLots=(ledger:StockLedgerV5,orderId:string,lineId:string,places:readonly StockLocation[]=[])=>stockReturnLotsV5(ledger,places,orderId,lineId);
export const stockPlanningFactsAt=(ledger:StockLedgerV5,points:readonly StockBalancePoint[],places:readonly StockLocation[]=[])=>stockPlanningFactsAtV5(ledger,places,points);
export const stockPurchaseBalancesAt=(ledger:StockLedgerV5,points:readonly StockBalancePoint[],places:readonly StockLocation[]=[])=>new Map([...stockPlanningFactsAt(ledger,points,places)].map(([key,{availableMilli,shortMilli}])=>[key,{availableMilli,shortMilli}]));
export const locationEnabled=(ledger:StockLedgerV5)=>ledger.events.some(e=>e.action.type==='location_enable');
