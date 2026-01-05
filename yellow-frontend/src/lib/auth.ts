import { AuthChallengeResponse, createAuthRequestMessage, createEIP712AuthMessageSigner, createAuthVerifyMessage, RPCResponse, RPCMethod } from '@erc7824/nitrolite';
import { Client } from 'yellow-ts';
import { type WalletClient, type Address } from 'viem';
import { generateSessionKey, type SessionKey } from './utils';

const APP_NAME = 'Yellow Tutorial App';
const AUTH_SCOPE = 'test.app';
const SESSION_DURATION = 3600; // 1 hour

export async function authenticate(
    client: Client, 
    walletClient: WalletClient, 
    address: Address
): Promise<SessionKey> {
    console.log(`Authenticating wallet: ${address}`);

    const sessionKey = generateSessionKey();
    const sessionExpireTimestamp = String(Math.floor(Date.now() / 1000) + SESSION_DURATION);

    // Create authentication message with session configuration
    const authMessage = await createAuthRequestMessage({
        address: address,
        session_key: sessionKey.address,
        application: APP_NAME,
        allowances: [{
            asset: 'usdc',
            amount: '0.01',
        }],
        expires_at: BigInt(sessionExpireTimestamp),
        scope: AUTH_SCOPE,
    });

    return new Promise((resolve, reject) => {
        // Set up listener for the challenge
        const cleanup = client.listen(async (message: RPCResponse) => {
            try {
                if (message.method === RPCMethod.AuthChallenge) {
                    console.log('Received Auth Challenge', message);
                    
                    const challengeMessage = message as AuthChallengeResponse;

                    const authParams = {
                        scope: AUTH_SCOPE,
                        application: address,
                        participant: sessionKey.address,
                        expire: sessionExpireTimestamp,
                        allowances: [{
                            asset: 'usdc',
                            amount: '0.01',
                        }],
                        session_key: sessionKey.address,
                        expires_at: BigInt(sessionExpireTimestamp),
                    };

                    const eip712Signer = createEIP712AuthMessageSigner(walletClient, authParams, { name: APP_NAME });

                    const authVerifyMessage = await createAuthVerifyMessage(eip712Signer, challengeMessage);

                    console.log('Sending Auth Verify', authVerifyMessage);
                    await client.sendMessage(authVerifyMessage);
                } 
                else if (message.method === RPCMethod.AuthVerify) {
                    if (message.params.success) {
                        console.log('Authentication Successful');
                        cleanup(); // Stop listening
                        resolve(sessionKey);
                    } else {
                        console.error('Authentication Failed', message);
                        cleanup();
                        reject(new Error('Authentication failed'));
                    }
                }
                else if (message.method === RPCMethod.Error) {
                    console.error('Error received', message);
                    // cleanup(); // Don't necessarily cleanup on any error, but maybe on auth error
                }
            } catch (error) {
                console.error('Error during authentication flow', error);
                cleanup();
                reject(error);
            }
        });

        // Send the initial request
        client.sendMessage(authMessage).catch((err) => {
            console.error("Failed to send auth message", err);
            reject(err);
        });
    });
}

