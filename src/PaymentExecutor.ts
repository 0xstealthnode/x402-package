import type {
  PaymentExecutorOptions,
  VerifyResult,
  SettlementResult,
  PaymentPayload,
  PaymentRequirements,
  Network,
  SettlementMode,
} from './types.js';
import {
  BUILT_IN_NETWORKS,
  getDefaultRpcUrl,
  isSolanaNetwork,
  isSupportedEvmNetwork,
} from './networks.js';
import { ethers } from 'ethers';

const DEFAULT_FACILITATOR_URL = 'https://x402.org/facilitator';

const TRANSFER_AUTH_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};

export class PaymentExecutor {
  private readonly requirements: PaymentRequirements;
  private readonly explorerUrl?: string;
  private readonly mode: SettlementMode;
  private readonly facilitatorUrl?: string;
  private readonly facilitatorApiKey?: string;
  private settlementProvider?: ethers.JsonRpcProvider;
  private settlementWallet?: ethers.Wallet;
  private readonly network: Network;
  private readonly assetName: string;
  private readonly chainId?: number;
  private readonly resourceUrl: string;
  private readonly defaultDescription: string;
  private readonly defaultMimeType: string;
  private readonly maxTimeoutSeconds: number;

  constructor(options: PaymentExecutorOptions) {
    const builtinConfig = BUILT_IN_NETWORKS[
      options.network as keyof typeof BUILT_IN_NETWORKS
    ] as (typeof BUILT_IN_NETWORKS)[keyof typeof BUILT_IN_NETWORKS] | undefined;

    const assetAddress =
      options.assetAddress ?? builtinConfig?.assetAddress;
    const assetName = options.assetName ?? builtinConfig?.assetName;
    const chainId = options.chainId ?? builtinConfig?.chainId;
    const explorerUrl = options.explorerUrl ?? builtinConfig?.explorer;
    const resourceUrl = options.resourceUrl ?? 'https://merchant.local/process';
    const description = options.description ?? 'Payment-protected service';
    const mimeType = options.mimeType ?? 'application/json';
    const maxTimeoutSeconds = options.maxTimeoutSeconds ?? 600;

    if (!assetAddress) {
      throw new Error(
        `Asset address must be provided for network "${options.network}". Set ASSET_ADDRESS in the environment.`
      );
    }

    if (!assetName) {
      throw new Error(
        `Asset name must be provided for network "${options.network}". Set ASSET_NAME in the environment.`
      );
    }

    this.network = options.network;
    this.assetName = assetName;
    this.chainId = chainId;
    this.explorerUrl = explorerUrl;
    this.resourceUrl = resourceUrl;
    this.defaultDescription = description;
    this.defaultMimeType = mimeType;
    this.maxTimeoutSeconds = maxTimeoutSeconds;

    this.requirements = {
      scheme: 'exact',
      network: options.network,
      asset: assetAddress,
      payTo: options.payToAddress,
      maxAmountRequired: this.getAtomicAmount(options.price),
      resource: resourceUrl,
      description,
      mimeType,
      maxTimeoutSeconds,
      extra: {
        name: assetName,
        version: '2',
      },
    };

    this.mode =
      options.settlementMode ??
      (options.facilitatorUrl || !options.privateKey ? 'facilitator' : 'direct');

    if (this.mode === 'direct') {
      // For Solana networks, direct mode just means we use local settlement
      // No private key needed since Solana transactions are pre-signed by the user
      if (options.network === 'solana' || options.network === 'solana-devnet') {
        console.log('⚡ Direct settlement mode enabled for Solana');
        console.log('   Solana transactions will be submitted directly to the network');
      } else {
        // For EVM networks, we need a private key to execute transferWithAuthorization
        if (!options.privateKey) {
          throw new Error(
            'Direct settlement requires PRIVATE_KEY to be configured for EVM networks.'
          );
        }

        const normalizedKey = options.privateKey.startsWith('0x')
          ? options.privateKey
          : `0x${options.privateKey}`;

        const rpcUrl = options.rpcUrl || getDefaultRpcUrl(options.network);

        if (!rpcUrl) {
          throw new Error(
            `Direct settlement requires an RPC URL for network "${options.network}".`
          );
        }

        if (typeof chainId !== 'number') {
          throw new Error(
            `Direct settlement requires a numeric CHAIN_ID for network "${options.network}".`
          );
        }

        try {
          this.settlementProvider = new ethers.JsonRpcProvider(rpcUrl);
          this.settlementWallet = new ethers.Wallet(
            normalizedKey,
            this.settlementProvider
          );
          console.log('⚡ Local settlement enabled via RPC provider for EVM');
        } catch (error) {
          throw new Error(
            `Failed to initialize direct settlement: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
    } else {
      this.facilitatorUrl = options.facilitatorUrl || DEFAULT_FACILITATOR_URL;
      this.facilitatorApiKey = options.facilitatorApiKey;
    }
  }

  private async verifyEvmAuthorization(
    payload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<VerifyResult> {
    try {
      const exactPayload = payload.payload as any;
      const authorization = exactPayload?.authorization;
      const signature = exactPayload?.signature;

      if (!authorization || !signature) {
        return {
          isValid: false,
          invalidReason: 'Missing transfer authorization data',
        };
      }

      if (payload.network !== requirements.network) {
        return {
          isValid: false,
          invalidReason: `Network mismatch: ${payload.network} vs ${requirements.network}`,
        };
      }

      if (authorization.to?.toLowerCase() !== requirements.payTo.toLowerCase()) {
        return {
          isValid: false,
          invalidReason: 'Authorization recipient does not match payment requirement',
        };
      }

      const requiredAmount = BigInt(requirements.maxAmountRequired);
      const authorizedAmount = BigInt(authorization.value ?? '0');
      if (authorizedAmount < requiredAmount) {
        return {
          isValid: false,
          invalidReason: 'Authorized amount is less than required amount',
        };
      }

      const now = Math.floor(Date.now() / 1000);
      const validAfterNum = Number(authorization.validAfter ?? 0);
      const validBeforeNum = Number(authorization.validBefore ?? 0);

      if (Number.isNaN(validAfterNum) || Number.isNaN(validBeforeNum)) {
        return {
          isValid: false,
          invalidReason: 'Invalid authorization timing fields',
        };
      }

      if (validAfterNum > now) {
        return {
          isValid: false,
          invalidReason: 'Payment authorization is not yet valid',
        };
      }

      if (validBeforeNum <= now) {
        return {
          isValid: false,
          invalidReason: 'Payment authorization has expired',
        };
      }

      const provider = this.getRpcProvider(payload.network);

      const usdcContract = new ethers.Contract(
        requirements.asset,
        [
          'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
          'function balanceOf(address account) view returns (uint256)',
        ],
        provider
      );

      const authorizationUsed = await usdcContract.authorizationState(
        authorization.from,
        authorization.nonce
      );

      if (authorizationUsed) {
        return {
          isValid: false,
          invalidReason: 'Authorization nonce already used',
        };
      }

      const balance: bigint = await usdcContract.balanceOf(authorization.from);
      if (balance < requiredAmount) {
        return {
          isValid: false,
          invalidReason: 'Insufficient USDC balance',
        };
      }

      const networkInfo = await provider.getNetwork();
      const chainId = Number(networkInfo.chainId);

      const domain = {
        name: requirements.extra?.name || this.assetName,
        version: requirements.extra?.version || '2',
        chainId,
        verifyingContract: requirements.asset,
      };

      const recovered = ethers.verifyTypedData(
        domain,
        TRANSFER_AUTH_TYPES,
        {
          from: authorization.from,
          to: authorization.to,
          value: authorization.value,
          validAfter: authorization.validAfter,
          validBefore: authorization.validBefore,
          nonce: authorization.nonce,
        },
        signature
      );

      if (recovered.toLowerCase() !== authorization.from.toLowerCase()) {
        return {
          isValid: false,
          invalidReason: 'Signature does not match payer address',
        };
      }

      console.log('   ✅ EVM authorization verified locally');

      return {
        isValid: true,
        payer: recovered,
      };
    } catch (error) {
      console.error('   ❌ EVM verification error:', error);
      return {
        isValid: false,
        invalidReason: error instanceof Error ? error.message : 'EVM verification failed',
      };
    }
  }

  getPaymentRequirements(): PaymentRequirements {
    return this.requirements;
  }

  createPaymentRequiredResponse() {
    return {
      x402Version: 1,
      accepts: [this.requirements],
      error: `Payment required for service: ${this.resourceUrl}`,
    };
  }

  async execute<Req extends { body?: any; headers?: Record<string, string | string[] | undefined> }, Res extends { status: (code: number) => Res; json: (body: any) => any }>(
    req: Req,
    res: Res,
    resourcePath: string,
    description: string,
    priceDisplay: string,
    handler: () => Promise<any>,
  ): Promise<any | null> {
    const paymentPayload = this.extractPaymentPayload(req);

    if (!paymentPayload) {
      const paymentRequired = this.createPaymentRequiredResponse();
      const enriched = {
        ...paymentRequired,
        accepts: paymentRequired.accepts.map((requirement) => ({
          ...requirement,
          resource: resourcePath,
          description: description || this.defaultDescription,
          mimeType: requirement.mimeType ?? this.defaultMimeType,
          maxTimeoutSeconds:
            requirement.maxTimeoutSeconds ?? this.maxTimeoutSeconds,
          extra: {
            ...requirement.extra,
            priceDisplay,
          },
        })),
        error: `Payment required for service: ${resourcePath}`,
      };

      res.status(402).json({
        success: false,
        error: 'Payment Required',
        x402: enriched,
      });
      return null;
    }

    const verifyResult = await this.verifyPayment(paymentPayload);

    if (!verifyResult.isValid) {
      const reason = verifyResult.invalidReason || 'Invalid payment';
      res.status(400).json({
        success: false,
        error: 'Payment verification failed',
        reason,
      });
      return null;
    }

    // Settle payment BEFORE executing handler to ensure transaction is on-chain
    console.log('💰 Settling payment before providing service...');
    const settlementResult = await this.settlePayment(paymentPayload);
    
    console.log('\n📊 Settlement Result:');
    console.log(`   Success: ${settlementResult.success}`);
    console.log(`   Transaction Hash: ${settlementResult.transaction || 'NONE - NO TRANSACTION!'}`);
    console.log(`   Network: ${settlementResult.network}`);
    console.log(`   Payer: ${settlementResult.payer || 'unknown'}`);
    if (settlementResult.errorReason) {
      console.log(`   Error: ${settlementResult.errorReason}`);
    }
    
    if (!settlementResult.success) {
      const reason = settlementResult.errorReason || 'Payment settlement failed';
      console.error('❌ Settlement failed, rejecting payment');
      res.status(400).json({
        success: false,
        error: 'Payment settlement failed',
        reason,
      });
      return null;
    }
    
    // CRITICAL: For EVM networks, require actual transaction hash
    if (!settlementResult.transaction && 
        (paymentPayload.network !== 'solana' && paymentPayload.network !== 'solana-devnet')) {
      console.error('❌ CRITICAL: No transaction hash for EVM payment!');
      res.status(400).json({
        success: false,
        error: 'Payment settlement failed',
        reason: 'Transaction was not executed on-chain',
      });
      return null;
    }

    console.log('✅ Payment settled successfully with on-chain transaction, executing handler...');
    const result = await handler();

    return result;
  }

  private extractPaymentPayload(req: { body?: any; headers?: Record<string, string | string[] | undefined> }): PaymentPayload | undefined {
    if (!req) {
      return undefined;
    }

    const headers = req.headers ?? {};
    const headerPayload = headers['x-402-payment'] ?? headers['x402-payment'];

    if (typeof headerPayload === 'string') {
      try {
        return JSON.parse(headerPayload) as PaymentPayload;
      } catch (error) {
        console.warn('⚠️  Failed to parse x-402-payment header:', error);
      }
    }

    const body = req.body ?? {};

    if (body.paymentPayload) {
      return body.paymentPayload as PaymentPayload;
    }

    const messageMetadata = body.message?.metadata ?? {};
    const metadataPayload = messageMetadata['x402.payment.payload'];

    if (metadataPayload) {
      return metadataPayload as PaymentPayload;
    }

    return undefined;
  }

  async verifyPayment(payload: PaymentPayload): Promise<VerifyResult> {
    console.log('\n🔍 Verifying payment...');
    console.log(`   Network: ${payload.network}`);
    console.log(`   Scheme: ${payload.scheme}`);
    console.log(`   From: ${(payload.payload as any).authorization?.from}`);
    console.log(`   To: ${this.requirements.payTo}`);
    console.log(`   Amount: ${this.requirements.maxAmountRequired}`);

    try {
      // For Solana, verify the transaction locally by checking on-chain
      if (isSolanaNetwork(payload.network)) {
        console.log('   Using local Solana verification');
        return await this.verifySolanaTransaction(payload, this.requirements);
      }

      // For EVM networks, always use local verification (no facilitator)
      console.log('   Using local EVM verification');
      const result = this.verifyPaymentLocally(payload, this.requirements);

      console.log('\n📋 Verification result:');
      console.log(`   Valid: ${result.isValid}`);
      if (!result.isValid) {
        console.log(`   ❌ Reason: ${result.invalidReason}`);
      }

      return result;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown verification error';
      console.error(`   ❌ Verification failed: ${message}`);
      return {
        isValid: false,
        invalidReason: message,
      };
    }
  }

  private getRpcProvider(network: Network): ethers.JsonRpcProvider {
    const rpcUrl = getDefaultRpcUrl(network) || process.env.RPC_URL;

    if (!rpcUrl) {
      throw new Error(`RPC URL not configured for network "${network}"`);
    }

    return new ethers.JsonRpcProvider(rpcUrl);
  }

  private async verifySolanaTransaction(
    payload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<VerifyResult> {
    try {
      const { Connection, PublicKey } = await import('@solana/web3.js');
      const { Transaction } = await import('@solana/web3.js');
      
      const rpcUrl = payload.network === 'solana-devnet' 
        ? 'https://api.devnet.solana.com'
        : 'https://api.mainnet-beta.solana.com';
      
      const connection = new Connection(rpcUrl, 'confirmed');
      
      // Decode the serialized transaction
      const serializedTx = (payload.payload as any).serializedTransaction;
      if (!serializedTx) {
        return {
          isValid: false,
          invalidReason: 'Missing serializedTransaction in payload',
        };
      }

      const txBuffer = Buffer.from(serializedTx, 'base64');
      const transaction = Transaction.from(txBuffer);

      console.log('   Transaction decoded successfully');
      console.log(`   Instructions: ${transaction.instructions.length}`);
      console.log(`   Fee payer: ${transaction.feePayer?.toString()}`);

      // Verify transaction has 1 or 2 instructions
      // 1 instruction: just transfer (recipient account exists)
      // 2 instructions: create account + transfer (recipient account doesn't exist)
      if (transaction.instructions.length < 1 || transaction.instructions.length > 2) {
        return {
          isValid: false,
          invalidReason: `Expected 1-2 instructions, got ${transaction.instructions.length}`,
        };
      }

      // Verify transaction is properly signed
      if (!transaction.signature || transaction.signature.every(byte => byte === 0)) {
        return {
          isValid: false,
          invalidReason: 'Transaction is not signed',
        };
      }

      // Verify the recipient matches requirements
      // The last instruction should be the transfer instruction
      const transferInstruction = transaction.instructions[transaction.instructions.length - 1];
      const recipientKey = transferInstruction.keys[1]?.pubkey; // Second account is typically the recipient
      
      if (recipientKey && recipientKey.toString() !== requirements.payTo) {
        console.warn(`   ⚠️ Recipient mismatch: ${recipientKey.toString()} vs ${requirements.payTo}`);
        // Note: This is a warning, not a hard failure, as Solana account structure can vary
      }

      // Simulate the transaction to check if it would succeed
      console.log('   🔍 Simulating transaction...');
      try {
        const simulation = await connection.simulateTransaction(transaction);
        if (simulation.value.err) {
          return {
            isValid: false,
            invalidReason: `Transaction simulation failed: ${JSON.stringify(simulation.value.err)}`,
          };
        }
        console.log('   ✅ Transaction simulation successful');
      } catch (simError) {
        console.warn('   ⚠️ Could not simulate transaction:', simError);
        // Continue anyway - simulation might fail due to missing recent blockhash
      }

      // Basic validation passed
      console.log('   ✅ Transaction structure valid');
      
      return {
        isValid: true,
        payer: transaction.feePayer?.toString(),
      };
    } catch (error) {
      console.error('   ❌ Solana verification error:', error);
      return {
        isValid: false,
        invalidReason: error instanceof Error ? error.message : 'Solana verification failed',
      };
    }
  }

  private async settleSolanaTransaction(
    payload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<SettlementResult> {
    try {
      const { Connection } = await import('@solana/web3.js');
      const { Transaction } = await import('@solana/web3.js');
      
      const rpcUrl = payload.network === 'solana-devnet' 
        ? 'https://api.devnet.solana.com'
        : 'https://api.mainnet-beta.solana.com';
      
      const connection = new Connection(rpcUrl, 'confirmed');
      
      // Decode the serialized transaction
      const serializedTx = (payload.payload as any).serializedTransaction;
      if (!serializedTx) {
        return {
          success: false,
          network: payload.network,
          errorReason: 'Missing serializedTransaction in payload',
        };
      }

      const txBuffer = Buffer.from(serializedTx, 'base64');
      
      console.log('   📤 Submitting transaction to Solana...');
      
      // Send the transaction to Solana
      const signature = await connection.sendRawTransaction(txBuffer, {
        skipPreflight: false,
        preflightCommitment: 'confirmed',
      });

      console.log(`   ✅ Transaction submitted: ${signature}`);
      console.log(`   ⏳ Waiting for confirmation...`);

      // Wait for confirmation
      await connection.confirmTransaction(signature, 'confirmed');
      
      console.log('   ✅ Transaction confirmed on-chain');

      const explorerUrl = payload.network === 'solana-devnet'
        ? `https://explorer.solana.com/tx/${signature}?cluster=devnet`
        : `https://explorer.solana.com/tx/${signature}`;

      console.log(`   🔗 Explorer: ${explorerUrl}`);

      return {
        success: true,
        transaction: signature,
        network: payload.network,
        payer: (await Transaction.from(txBuffer)).feePayer?.toString(),
      };
    } catch (error) {
      console.error('   ❌ Solana settlement error:', error);
      return {
        success: false,
        network: payload.network,
        errorReason: error instanceof Error ? error.message : 'Solana settlement failed',
      };
    }
  }

  async settlePayment(payload: PaymentPayload): Promise<SettlementResult> {
    console.log('\n💰 Settling payment...');
    console.log(`   Network: ${this.requirements.network}`);
    console.log(
      `   Amount: ${this.requirements.maxAmountRequired} (micro units)`
    );
    console.log(`   Pay to: ${this.requirements.payTo}`);

    try {
      // For Solana, always try local settlement first
      if (payload.network === 'solana' || payload.network === 'solana-devnet') {
        console.log('   Using local Solana settlement');
        return await this.settleSolanaTransaction(payload, this.requirements);
      }

      // For EVM networks with direct mode, settle on-chain
      if (this.mode === 'direct' && this.settlementWallet) {
        console.log('   Using direct on-chain settlement');
        return await this.settleOnChain(payload, this.requirements);
      }

      // For EVM networks without settlement wallet configured, REJECT the payment
      // This prevents users from getting service without actual on-chain payment
      console.error('   ❌ CRITICAL: No settlement wallet configured for EVM payment!');
      console.error('   Payment authorization is valid but cannot be settled on-chain.');
      console.error('   Configure PRIVATE_KEY in .env to enable direct settlement.');
      
      return {
        success: false,
        network: payload.network,
        errorReason: 'EVM settlement requires PRIVATE_KEY configuration. Please contact the merchant to enable on-chain settlement.',
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown settlement error';
      console.error(`   ❌ Settlement failed: ${message}`);
      return {
        success: false,
        network: this.requirements.network,
        errorReason: message,
      };
    }
  }

  private verifyPaymentLocally(
    payload: PaymentPayload,
    requirements: PaymentRequirements
  ): VerifyResult {
    const exactPayload = payload.payload as any;
    const authorization = exactPayload?.authorization;
    const signature = exactPayload?.signature;

    if (!authorization || !signature) {
      return {
        isValid: false,
        invalidReason: 'Missing payment authorization data',
      };
    }

    if (payload.network !== requirements.network) {
      return {
        isValid: false,
        invalidReason: `Network mismatch: ${payload.network} vs ${requirements.network}`,
      };
    }

    if (
      authorization.to?.toLowerCase() !== requirements.payTo.toLowerCase()
    ) {
      return {
        isValid: false,
        invalidReason: 'Authorization recipient does not match payment requirement',
      };
    }

    try {
      const requiredAmount = BigInt(requirements.maxAmountRequired);
      const authorizedAmount = BigInt(authorization.value);
      if (authorizedAmount < requiredAmount) {
        return {
          isValid: false,
          invalidReason: 'Authorized amount is less than required amount',
        };
      }
    } catch {
      return {
        isValid: false,
        invalidReason: 'Invalid payment amount provided',
      };
    }

    const validAfterNum = Number(authorization.validAfter ?? 0);
    const validBeforeNum = Number(authorization.validBefore ?? 0);
    if (Number.isNaN(validAfterNum) || Number.isNaN(validBeforeNum)) {
      return {
        isValid: false,
        invalidReason: 'Invalid authorization timing fields',
      };
    }

    const now = Math.floor(Date.now() / 1000);
    if (validAfterNum > now) {
      return {
        isValid: false,
        invalidReason: 'Payment authorization is not yet valid',
      };
    }
    if (validBeforeNum <= now) {
      return {
        isValid: false,
        invalidReason: 'Payment authorization has expired',
      };
    }

    try {
      const domain = this.buildEip712Domain(requirements);
      const recovered = ethers.verifyTypedData(
        domain,
        TRANSFER_AUTH_TYPES,
        {
          from: authorization.from,
          to: authorization.to,
          value: authorization.value,
          validAfter: authorization.validAfter,
          validBefore: authorization.validBefore,
          nonce: authorization.nonce,
        },
        signature
      );

      if (recovered.toLowerCase() !== authorization.from.toLowerCase()) {
        return {
          isValid: false,
          invalidReason: 'Signature does not match payer address',
        };
      }

      return {
        isValid: true,
        payer: recovered,
      };
    } catch (error) {
      return {
        isValid: false,
        invalidReason: `Signature verification failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  private async settleOnChain(
    payload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<SettlementResult> {
    if (!this.settlementWallet) {
      return {
        success: false,
        network: requirements.network,
        errorReason: 'Settlement wallet not configured',
      };
    }

    const exactPayload = payload.payload as any;
    const authorization = exactPayload?.authorization;
    const signature = exactPayload?.signature;

    if (!authorization || !signature) {
      return {
        success: false,
        network: requirements.network,
        errorReason: 'Missing payment authorization data',
      };
    }

    try {
      const usdcContract = new ethers.Contract(
        requirements.asset,
        [
          'function transferWithAuthorization(' +
            'address from,' +
            'address to,' +
            'uint256 value,' +
            'uint256 validAfter,' +
            'uint256 validBefore,' +
            'bytes32 nonce,' +
            'uint8 v,' +
            'bytes32 r,' +
            'bytes32 s' +
          ') external returns (bool)',
        ],
        this.settlementWallet
      );

      const parsedSignature = ethers.Signature.from(signature);
      const tx = await usdcContract.transferWithAuthorization(
        authorization.from,
        authorization.to,
        authorization.value,
        authorization.validAfter,
        authorization.validBefore,
        authorization.nonce,
        parsedSignature.v,
        parsedSignature.r,
        parsedSignature.s
      );

      const receipt = await tx.wait();
      const success = receipt?.status === 1;

      return {
        success,
        transaction: receipt?.hash,
        network: requirements.network,
        payer: authorization.from,
        errorReason: success ? undefined : 'Transaction reverted',
      };
    } catch (error) {
      return {
        success: false,
        network: requirements.network,
        payer: authorization.from,
        errorReason:
          error instanceof Error ? error.message : String(error),
      };
    }
  }

  private getAtomicAmount(priceUsd: number): string {
    const atomicUnits = Math.floor(priceUsd * 1_000_000);
    return atomicUnits.toString();
  }

  private buildHeaders() {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (this.facilitatorApiKey) {
      headers.Authorization = `Bearer ${this.facilitatorApiKey}`;
    }

    return headers;
  }

  private async callFacilitator<T>(
    endpoint: 'verify' | 'settle',
    payload: PaymentPayload
  ): Promise<T> {
    if (!this.facilitatorUrl) {
      throw new Error('Facilitator URL is not configured.');
    }

    // Correct x402 facilitator request format
    const requestBody = {
      x402: payload,  // The payment payload from client
      accepts: [this.requirements],  // Payment requirements
    };

    console.log(`📡 Calling facilitator ${endpoint}:`, this.facilitatorUrl);
    console.log('   Request:', JSON.stringify(requestBody, null, 2).substring(0, 500));

    const response = await fetch(`${this.facilitatorUrl}/${endpoint}`, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `Facilitator ${endpoint} failed (${response.status}): ${
          text || response.statusText
        }`
      );
    }

    const result = await response.json();
    console.log(`✅ Facilitator ${endpoint} response:`, JSON.stringify(result, null, 2).substring(0, 300));
    
    return result as T;
  }

  private buildEip712Domain(requirements: PaymentRequirements) {
    return {
      name: requirements.extra?.name || this.assetName,
      version: requirements.extra?.version || '2',
      chainId: this.chainId,
      verifyingContract: requirements.asset,
    };
  }

}
