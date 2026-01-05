import { useState, useEffect, useRef } from 'react';
import './App.css';
import {
  createWalletClient,
  createPublicClient,
  custom,
  http,
  parseUnits,
  formatUnits,
  type WalletClient,
  type PublicClient,
  type Address,
  type Hex
} from 'viem';
import { polygon } from 'viem/chains';
import { Client } from 'yellow-ts';
import {
  NitroliteClient,
  WalletStateSigner,
  createECDSAMessageSigner,
  createCreateChannelMessage,
  createTransferMessage,
  createGetConfigMessage,
  createResizeChannelMessage,
  RPCMethod,
  RPCResponse,
  Channel,
  StateIntent,
  Allocation,
  ContractAddresses,
  State,
  FinalState
} from '@erc7824/nitrolite';
import { authenticate } from './lib/auth';
import { type SessionKey, getContractAddresses } from './lib/utils';
import { Buffer } from 'buffer';

// Polyfill for browser environment if needed
if (typeof window !== 'undefined') {
  window.Buffer = Buffer;
}

// Configuration for Polygon Mainnet
const CURRENT_CHAIN = polygon;
const POLYGON_CHAIN_ID = CURRENT_CHAIN.id;
const USDC_TOKEN_POLYGON = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'; // USDC on Polygon
const USDC_DECIMALS = 6;
const YELLOW_WS_URL = 'wss://clearnet.yellow.com/ws';

function App() {
  const [logs, setLogs] = useState<React.ReactNode[]>([]);
  const [walletClient, setWalletClient] = useState<WalletClient | null>(null);
  const [publicClient, setPublicClient] = useState<PublicClient | null>(null);
  const [address, setAddress] = useState<Address | null>(null);
  const [yellowClient, setYellowClient] = useState<Client | null>(null);
  const [sessionKey, setSessionKey] = useState<SessionKey | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [balance, setBalance] = useState<string>('0');

  // Input states
  const [depositAmount, setDepositAmount] = useState('0.01');
  const [channelAmount, setChannelAmount] = useState('0.01');
  const [resizeChannelId, setResizeChannelId] = useState('');
  const [resizeAmount, setResizeAmount] = useState('0');
  const [allocateAmount, setAllocateAmount] = useState('0');
  const [tipDestination, setTipDestination] = useState('0x4CbEe7aD42d33e9D3B41e8b6FAcA2f6f173C8A94');
  const [tipAmount, setTipAmount] = useState('0.01');

  const log = (msg: string | object, hash?: string) => {
    const text = typeof msg === 'object' ? JSON.stringify(msg, null, 2) : msg;
    console.log(text);
    const logElement = (
      <div>
        <span>[{new Date().toLocaleTimeString()}] {text}</span>
        {hash && (
          <a
            href={`https://polygonscan.com/tx/${hash}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: '#646cff', marginLeft: '10px' }}
          >
            View on Explorer
          </a>
        )}
      </div>
    );
    // Use functional update but we need to store JSX elements instead of strings now
    setLogs(prev => [...prev, logElement]);
  };

  const connectWallet = async () => {
    try {
      if (!window.ethereum) {
        log('No crypto wallet found. Please install MetaMask or similar.');
        return;
      }

      // 1. Create temporary client to request access
      const tempWallet = createWalletClient({
        chain: CURRENT_CHAIN,
        transport: custom(window.ethereum)
      });

      const publicC = createPublicClient({
        chain: CURRENT_CHAIN,
        transport: http()
      });

      const [addr] = await tempWallet.requestAddresses();

      // 2. Create the actual client with the account attached
      const walletWithAccount = createWalletClient({
        account: addr,
        chain: CURRENT_CHAIN,
        transport: custom(window.ethereum)
      });

      setWalletClient(walletWithAccount);
      setPublicClient(publicC);
      setAddress(addr);
      log(`Wallet connected: ${addr} (${CURRENT_CHAIN.name})`);

      // Fetch balance
      const bal = await publicC.readContract({
        address: USDC_TOKEN_POLYGON as Address,
        abi: [{
          name: 'balanceOf',
          type: 'function',
          stateMutability: 'view',
          inputs: [{ name: 'account', type: 'address' }],
          outputs: [{ name: '', type: 'uint256' }],
        }],
        functionName: 'balanceOf',
        args: [addr],
      });
      setBalance(formatUnits(bal as bigint, USDC_DECIMALS));

    } catch (err: any) {
      log(`Error connecting wallet: ${err.message}`);
    }
  };

  const connectYellow = async () => {
    if (!walletClient || !address) {
      log('Please connect wallet first');
      return;
    }

    try {
      const client = new Client({
        url: YELLOW_WS_URL,
      });

      await client.connect();
      log('Connected to Yellow WebSocket');
      setYellowClient(client);

      const sKey = await authenticate(client, walletClient, address);
      setSessionKey(sKey);
      setIsAuthenticated(true);
      log('Authenticated with Yellow Network');

      // Setup listeners
      client.listen(async (message: RPCResponse) => {
        if (message.method === RPCMethod.BalanceUpdate) {
          log(`Balance Update: ${JSON.stringify(message.params)}`);
        } else if (message.method === RPCMethod.Error) {
          log(`Error from server: ${JSON.stringify(message.params)}`);
        }
      });

    } catch (err: any) {
      log(`Error connecting to Yellow: ${err.message}`);
    }
  };

  const depositToCustody = async () => {
    if (!walletClient || !publicClient || !address) return;
    try {
      log(`Depositing ${depositAmount} USDC to custody...`);
      const amountUnits = parseUnits(depositAmount, USDC_DECIMALS);
      console.log(POLYGON_CHAIN_ID, getContractAddresses(POLYGON_CHAIN_ID))
      const nitrolite = new NitroliteClient({
        walletClient,
        publicClient: publicClient as any,
        stateSigner: new WalletStateSigner(walletClient),
        addresses: getContractAddresses(POLYGON_CHAIN_ID),
        chainId: POLYGON_CHAIN_ID,
        challengeDuration: 3600n,
      });

      // Approve tokens first
      const approvalTx = await walletClient.writeContract({
        address: USDC_TOKEN_POLYGON as Address,
        abi: [{
          name: 'approve',
          type: 'function',
          stateMutability: 'nonpayable',
          inputs: [
            { name: 'spender', type: 'address' },
            { name: 'amount', type: 'uint256' }
          ],
          outputs: [{ name: '', type: 'bool' }]
        }],
        functionName: 'approve',
        args: [getContractAddresses(POLYGON_CHAIN_ID).custody as Address, amountUnits],
        chain: CURRENT_CHAIN,
        account: address
      });
      log(`Approval tx sent: ${approvalTx}`, approvalTx);
      await publicClient.waitForTransactionReceipt({ hash: approvalTx });
      log('Approval confirmed');

      const txHash = await nitrolite.deposit(USDC_TOKEN_POLYGON, amountUnits);
      log(`Deposit Transaction Hash: ${txHash}`, txHash);

      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      log(`Deposit Confirmed! Block: ${receipt.blockNumber}`);

    } catch (err: any) {
      log(`Deposit failed: ${err.message}`);
    }
  };

  const createChannel = async () => {
    if (!yellowClient || !sessionKey || !walletClient || !publicClient) return;
    try {
      log(`Creating channel with ${channelAmount} USDC...`);

      const sessionSigner = createECDSAMessageSigner(sessionKey.privateKey);

      const createMsg = await createCreateChannelMessage(sessionSigner, {
        chain_id: POLYGON_CHAIN_ID,
        // For Yellow Sandbox, sometimes token address must be omitted or specific. 
        // Trying to pass the asset name logic or finding the right one.
        // However, the error 'token not supported' with the address suggests the server validates it.
        // Let's try the official Base Sepolia USDC address again, but ensuring we are on the right chain.
        // If the server rejects 0x036... then it must have a different internal registry.
        // BUT, looking at the previous error: "failed to parse parameters" when it was MISSING.
        // And "token not supported" when it was present.
        // This implies the address IS checked.
        // Let's try a different known testnet USDC address or maybe the server expects us to use the 'ytest.usd' equivalent address?
        // Actually, if we use 'ytest.usd' in auth, maybe we shouldn't pass a token address here?
        // But the type requires it?
        // Let's try passing the address that corresponds to 'ytest.usd' if we can find it.
        // Since I can't find it, I will try to use the one from the tutorial if it differs.
        token: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
      });

      // We need to listen for the specific response for channel creation
      const cleanup = yellowClient.listen(async (message: RPCResponse) => {
        if (message.method === RPCMethod.CreateChannel) {
          log('Received CreateChannel response from server');
          cleanup(); // Stop listening for this specific flow

          const params = message.params;
          const nitrolite = new NitroliteClient({
            walletClient,
            publicClient: publicClient as any,
            stateSigner: new WalletStateSigner(walletClient),
            addresses: getContractAddresses(POLYGON_CHAIN_ID),
            chainId: POLYGON_CHAIN_ID,
            challengeDuration: 3600n,
          });

          try {
            const { channelId, txHash } = await nitrolite.createChannel({
              channel: params.channel as unknown as Channel,
              unsignedInitialState: {
                intent: params.state.intent as StateIntent,
                version: BigInt(params.state.version),
                data: params.state.stateData as Hex,
                allocations: params.state.allocations as Allocation[],
              },
              serverSignature: params.serverSignature as Hex,
            });

            log(`Channel Created on Chain! ID: ${channelId}`);
            log(`Transaction: ${txHash}`, txHash);
            setResizeChannelId(channelId); // Set for resizing convenience
          } catch (txErr: any) {
            log(`On-chain creation failed: ${txErr.message}`);
            console.error('Full creation error:', txErr);
            if (txErr.cause) console.error('Error cause:', txErr.cause);
            if (txErr.data) console.error('Error data:', txErr.data);
          }
        }
      });

      await yellowClient.sendMessage(createMsg);

    } catch (err: any) {
      log(`Create Channel failed: ${err.message}`);
    }
  };

  const handleResizeChannel = async () => {
    if (!yellowClient || !sessionKey || !walletClient || !publicClient || !resizeChannelId) return;
    try {
      log(`Resizing channel ${resizeChannelId}...`);

      const sessionSigner = createECDSAMessageSigner(sessionKey.privateKey);

      // 1. Get Config to find broker address
      const configMsg = await createGetConfigMessage(sessionSigner);

      const configListener = yellowClient.listen(async (message: RPCResponse) => {
        if (message.method === RPCMethod.GetConfig) {
          configListener(); // remove listener

          const { networks, brokerAddress } = message.params as any;
          const polygonNet = networks.find((n: any) => n.chainId === POLYGON_CHAIN_ID);

          if (!polygonNet) {
            log('Polygon network not found in config');
            return;
          }

          // Prepare resize message
          const rAmount = parseFloat(resizeAmount);
          const aAmount = parseFloat(allocateAmount);

          const isAllocating = aAmount > 0;
          const fundsDestination = (isAllocating ? brokerAddress : address) as Address;

          const resizeMsg = await createResizeChannelMessage(sessionSigner, {
            channel_id: resizeChannelId,
            ...(rAmount !== 0 && { resize_amount: parseUnits(resizeAmount, USDC_DECIMALS) }),
            ...(aAmount !== 0 && { allocate_amount: parseUnits(allocateAmount, USDC_DECIMALS) }),
            funds_destination: fundsDestination
          });

          // Listen for ResizeChannel response
          const resizeListener = yellowClient.listen(async (resMessage: RPCResponse) => {
            if (resMessage.method === RPCMethod.ResizeChannel) {
              resizeListener();
              log('Server approved resize. Executing on-chain...');

              const params = resMessage.params;
              const nitrolite = new NitroliteClient({
                walletClient,
                publicClient: publicClient as any,
                stateSigner: new WalletStateSigner(walletClient),
                addresses: {
                  custody: polygonNet.custodyAddress,
                  adjudicator: polygonNet.adjudicatorAddress
                },
                chainId: POLYGON_CHAIN_ID,
                challengeDuration: 3600n,
              });

              try {
                const previousState = await nitrolite.getChannelData(params.channelId as Hex);

                const { txHash } = await nitrolite.resizeChannel({
                  resizeState: {
                    channelId: params.channelId as Hex,
                    intent: params.state.intent as StateIntent,
                    version: BigInt(params.state.version),
                    data: params.state.stateData as Hex,
                    allocations: params.state.allocations as Allocation[],
                    serverSignature: params.serverSignature as Hex,
                  },
                  proofStates: [previousState.lastValidState as State]
                });

                log(`Resize Successful! Tx: ${txHash}`, txHash);
              } catch (txErr: any) {
                log(`Resize on-chain failed: ${txErr.message}`);
              }
            }
          });

          await yellowClient.sendMessage(resizeMsg);
        }
      });

      await yellowClient.sendMessage(configMsg);

    } catch (err: any) {
      log(`Resize failed: ${err.message}`);
    }
  };

  const sendTip = async () => {
    if (!yellowClient || !sessionKey) return;
    try {
      log(`Sending tip of ${tipAmount} USDC to ${tipDestination}...`);

      const sessionSigner = createECDSAMessageSigner(sessionKey.privateKey);

      const transferMsg = await createTransferMessage(sessionSigner, {
        destination: tipDestination,
        allocations: [{
          asset: 'usdc',
          amount: tipAmount
        }]
      });

      await yellowClient.sendMessage(transferMsg);
      log('Transfer message sent!');

    } catch (err: any) {
      log(`Tip failed: ${err.message}`);
    }
  };

  return (
    <div className="container">
      <h1>Yellow SDK Tutorial</h1>

      <div className="section">
        <h2>1. Connection</h2>
        {!address ? (
          <button onClick={connectWallet}>Connect Wallet</button>
        ) : (
          <div>
            <p>Connected: {address}</p>
            <p>USDC Balance: {balance}</p>
            {!isAuthenticated ? (
              <button onClick={connectYellow}>Connect & Auth to Yellow</button>
            ) : (
              <p className="success">Authenticated with Yellow!</p>
            )}
          </div>
        )}
      </div>

      <div className="section">
        <h2>2. Deposit to Custody</h2>
        <div className="input-group">
          <input
            type="number"
            value={depositAmount}
            onChange={(e) => setDepositAmount(e.target.value)}
            placeholder="Amount USDC"
          />
          <button onClick={depositToCustody} disabled={!address}>Deposit</button>
        </div>
      </div>

      <div className="section">
        <h2>3. Create Channel</h2>
        <div className="input-group">
          <input
            type="number"
            value={channelAmount}
            onChange={(e) => setChannelAmount(e.target.value)}
            placeholder="Amount USDC"
          />
          <button onClick={createChannel} disabled={!isAuthenticated}>Create Channel</button>
        </div>
      </div>

      <div className="section">
        <h2>4. Resize Channel</h2>
        <div className="input-group vertical">
          <input
            type="text"
            value={resizeChannelId}
            onChange={(e) => setResizeChannelId(e.target.value)}
            placeholder="Channel ID (0x...)"
          />
          <input
            type="number"
            value={resizeAmount}
            onChange={(e) => setResizeAmount(e.target.value)}
            placeholder="Resize Amount (+/-)"
          />
          <input
            type="number"
            value={allocateAmount}
            onChange={(e) => setAllocateAmount(e.target.value)}
            placeholder="Allocate Amount (+/-)"
          />
          <button onClick={handleResizeChannel} disabled={!isAuthenticated}>Resize Channel</button>
        </div>
      </div>

      <div className="section">
        <h2>5. Tip / Transfer</h2>
        <div className="input-group vertical">
          <input
            type="text"
            value={tipDestination}
            onChange={(e) => setTipDestination(e.target.value)}
            placeholder="Destination Address"
          />
          <input
            type="number"
            value={tipAmount}
            onChange={(e) => setTipAmount(e.target.value)}
            placeholder="Amount"
          />
          <button onClick={sendTip} disabled={!isAuthenticated}>Send Tip</button>
        </div>
      </div>

      <div className="logs">
        <h3>Logs</h3>
        <div className="log-window">
          {logs.map((l, i) => <div key={i}>{l}</div>)}
        </div>
      </div>
    </div>
  )
}

export default App
