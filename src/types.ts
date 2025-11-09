import type { Network, PaymentPayload, PaymentRequirements } from 'x402/types';

export type { Network, PaymentPayload, PaymentRequirements };

export type SettlementMode = 'facilitator' | 'direct';

export interface PaymentExecutorOptions {
  payToAddress: string;
  network: Network;
  price: number;
  facilitatorUrl?: string;
  facilitatorApiKey?: string;
  resourceUrl?: string;
  description?: string;
  mimeType?: string;
  maxTimeoutSeconds?: number;
  settlementMode?: SettlementMode;
  rpcUrl?: string;
  privateKey?: string;
  assetAddress?: string;
  assetName?: string;
  explorerUrl?: string;
  chainId?: number;
}

export interface VerifyResult {
  isValid: boolean;
  payer?: string;
  invalidReason?: string;
}

export interface SettlementResult {
  success: boolean;
  transaction?: string;
  network: string;
  payer?: string;
  errorReason?: string;
}

export interface HttpRequest {
  body?: any;
  headers?: Record<string, string | string[] | undefined>;
}

export interface HttpResponse {
  status: (code: number) => HttpResponse;
  json: (body: any) => any;
}
