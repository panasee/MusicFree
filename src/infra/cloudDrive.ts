import CryptoJS from 'crypto-js';

import NativeDrive from '@/native/specs/NativeDrive';

import { readDriveText, resolveDriveFile } from './oneDrive';

export interface CloudDrive {
    readonly provider: string;
    readIndex(
        path: string,
        limit: number,
    ): Promise<{ text: string; account: string }>;
    resolve(
        account: string,
        root: string,
        path: string,
        signal: AbortSignal,
    ): Promise<{
        url: string;
        id: string;
        version?: string;
        size: number;
    }>;
    signOut(): Promise<void>;
}

function native() {
    if (!NativeDrive) throw new Error('Android MSAL unavailable');
    return NativeDrive;
}

async function session(interactive: boolean) {
    const result = await native().session(interactive);
    if (!result.account || !result.token)
        throw new Error('Invalid drive session');
    return {
        account: CryptoJS.SHA256(result.account).toString(),
        token: result.token,
    };
}

export const oneDrive: CloudDrive = {
    provider: 'onedrive',
    async readIndex(path, limit) {
        const split = path.lastIndexOf('/');
        if (split <= 0 || !path.endsWith('.musix.json'))
            throw new Error('Invalid index path');
        const { account, token } = await session(true);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);
        try {
            const text = await readDriveText(
                path.slice(0, split),
                path.slice(split + 1),
                token,
                controller.signal,
                limit,
            );
            return { text, account };
        } finally {
            clearTimeout(timeout);
        }
    },
    async resolve(account, root, path, signal) {
        const current = await session(false);
        if (current.account !== account) throw new Error('Wrong drive account');
        const file = await resolveDriveFile(root, path, current.token, signal);
        return {
            id: file.id,
            size: file.size,
            url: file.url,
            version: file.cTag,
        };
    },
    signOut: () => native().signOut(),
};
