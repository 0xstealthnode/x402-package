import type { Network } from './types.js';

type BuiltInNetwork =
  | 'base'
  | 'base-sepolia'
  | 'polygon'
  | 'polygon-amoy'
  | 'avalanche-fuji'
  | 'avalanche'
  | 'iotex'
  | 'sei'
  | 'sei-testnet'
  | 'peaq'
  | 'solana-devnet'
  | 'solana';

export const BUILT_IN_NETWORKS: Record<
  BuiltInNetwork,
  {
    chainId?: number;
    assetAddress: string;
    assetName: string;
    explorer?: string;
  }
> = {
  base: {
    chainId: 8453,
    assetAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    assetName: 'USD Coin',
    explorer: 'https://basescan.org',
  },
  'base-sepolia': {
    chainId: 84532,
    assetAddress: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    assetName: 'USDC',
    explorer: 'https://sepolia.basescan.org',
  },
  polygon: {
    chainId: 137,
    assetAddress: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    assetName: 'USD Coin',
    explorer: 'https://polygonscan.com',
  },
  'polygon-amoy': {
    chainId: 80002,
    assetAddress: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582',
    assetName: 'USDC',
    explorer: 'https://amoy.polygonscan.com',
  },
  'avalanche-fuji': {
    chainId: 43113,
    assetAddress: '0x5425890298aed601595a70AB815c96711a31Bc65',
    assetName: 'USD Coin',
    explorer: 'https://testnet.snowtrace.io',
  },
  avalanche: {
    chainId: 43114,
    assetAddress: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',
    assetName: 'USD Coin',
    explorer: 'https://snowtrace.io',
  },
  iotex: {
    chainId: 4689,
    assetAddress: '0xcdf79194c6c285077a58da47641d4dbe51f63542',
    assetName: 'Bridged USDC',
    explorer: 'https://iotexscan.io',
  },
  sei: {
    chainId: 1329,
    assetAddress: '0xe15fc38f6d8c56af07bbcbe3baf5708a2bf42392',
    assetName: 'USDC',
    explorer: 'https://sei.explorers.guru',
  },
  'sei-testnet': {
    chainId: 1328,
    assetAddress: '0x4fcf1784b31630811181f670aea7a7bef803eaed',
    assetName: 'USDC',
    explorer: 'https://testnet.sei.explorers.guru',
  },
  peaq: {
    chainId: 3338,
    assetAddress: '0xbbA60da06c2c5424f03f7434542280FCAd453d10',
    assetName: 'USDC',
    explorer: 'https://scan.peaq.network',
  },
  'solana-devnet': {
    assetAddress: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    assetName: 'USDC',
    explorer: 'https://explorer.solana.com/?cluster=devnet',
  },
  solana: {
    assetAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    assetName: 'USDC',
    explorer: 'https://explorer.solana.com',
  },
};

export function getDefaultRpcUrl(network: Network): string | undefined {
  switch (network) {
    case 'base':
      return 'https://mainnet.base.org';
    case 'base-sepolia':
      return 'https://sepolia.base.org';
    case 'polygon':
      return 'https://polygon-rpc.com';
    case 'polygon-amoy':
      return 'https://rpc-amoy.polygon.technology';
    case 'avalanche':
      return 'https://api.avax.network/ext/bc/C/rpc';
    case 'avalanche-fuji':
      return 'https://api.avax-test.network/ext/bc/C/rpc';
    case 'iotex':
      return 'https://rpc.ankr.com/iotex';
    case 'sei':
      return 'https://sei-rpc.publicnode.com';
    case 'sei-testnet':
      return 'https://sei-testnet-rpc.publicnode.com';
    case 'peaq':
      return 'https://erpc.peaq.network';
    default:
      return undefined;
  }
}

export function isSolanaNetwork(network: Network): boolean {
  return network === 'solana' || network === 'solana-devnet';
}

export function isSupportedEvmNetwork(network: Network): boolean {
  if (isSolanaNetwork(network)) {
    return false;
  }
  const config = BUILT_IN_NETWORKS[network as BuiltInNetwork];
  return Boolean(config?.chainId);
}
