import {
    DocumentDirectoryPath,
    downloadFile,
    exists,
    hash,
    mkdir,
    moveFile,
    stat,
    unlink,
} from '@dr.pogodin/react-native-fs';
import CryptoJS from 'crypto-js';

import { oneDrive, type CloudDrive } from '@/infra/cloudDrive';
import { getNetworkClass } from '@/infra/network';
import { getObject, getOrCreateMMKV, setObject } from '@/infra/storage';

import type { MediaRef } from '@/types';

export const cloudPlatform = 'Musix';
const directory = () => DocumentDirectoryPath + '/musix-offline';
const store = () => getOrCreateMMKV('MusixCloud');
const providers: CloudDrive[] = [oneDrive];
const pending = new Set<string>();

export interface CloudFile {
    provider: string;
    account: string;
    root: string;
    path: string;
    sha256: string;
    size: number;
}

export function rememberCloudFiles(files: Map<string, CloudFile>) {
    for (const [id, file] of files) {
        if (!setObject(store(), id, file))
            throw new Error('Could not save drive mapping');
    }
}

function binding(item: MediaRef) {
    if (item.platform !== cloudPlatform || !/^[a-f0-9]{64}$/.test(item.id))
        throw new Error('Invalid Musix ID');
    // 从本机确认过的快照查路径，不信任插件或外部分享的歌曲字段。
    const file = getObject<CloudFile>(store(), item.id);
    if (
        !file ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !Number.isSafeInteger(file.size) ||
        file.size <= 0
    )
        throw new Error('Missing Musix file');
    return { file, path: directory() + '/' + item.id };
}

export async function cloudLocal(item: MediaRef) {
    const { file, path } = binding(item);
    if (!(await exists(path))) return;
    const info = await stat(path);
    if (!info.isFile() || Number(info.size) !== file.size)
        throw new Error('Invalid offline copy');
    return path;
}

export async function cloudSource(item: MediaRef, signal: AbortSignal) {
    const { file } = binding(item);
    const drive = providers.find(p => p.provider === file.provider);
    if (!drive) throw new Error('Missing drive provider');
    const remote = await drive.resolve(
        file.account,
        file.root,
        file.path,
        signal,
    );
    if (remote.size !== file.size) throw new Error('Cloud file changed');
    if (!remote.version) return { url: remote.url, cacheByKey: false };
    const fileVersion = CryptoJS.SHA256(
        JSON.stringify([
            file.provider,
            file.account,
            remote.id,
            remote.version,
            file.sha256,
        ]),
    ).toString();
    return { url: remote.url, fileVersion };
}

export function offlinePlaylists() {
    return getObject<string[]>(store(), 'playlists') ?? [];
}

function autoCopies() {
    return new Set(getObject<string[]>(store(), 'auto') ?? []);
}

function recordCopy(id: string, automatic: boolean) {
    const copies = autoCopies();
    if (automatic) copies.add(id);
    else if (!copies.delete(id)) return;
    if (!setObject(store(), 'auto', [...copies]))
        throw new Error('Cannot save offline state');
}

// 每次确认新快照才更新离线集合。所有规则合并去重，全部补齐后才释放不再受规则管理的副本。
export async function syncCloudCopies(
    groups: { id: string; tracks: string[] }[],
    selected: string[],
    progress: (n: number, total: number) => void,
) {
    const enabled = groups.filter(g => selected.includes(g.id));
    if (
        !setObject(
            store(),
            'playlists',
            enabled.map(g => g.id),
        )
    )
        throw new Error('Cannot save playlist rules');
    const wanted = new Set(enabled.flatMap(g => g.tracks));
    let done = 0;
    for (const id of wanted) {
        progress(++done, wanted.size);
        const item = { platform: cloudPlatform, id };
        if (await cloudLocal(item)) continue;
        if ((await getNetworkClass()) !== 'nonCellular')
            throw new Error('musix.wifi');
        await changeCloudCopy(item, true, true);
    }
    for (const id of autoCopies()) {
        if (wanted.has(id)) continue;
        const item = { platform: cloudPlatform, id };
        if (await cloudLocal(item)) await changeCloudCopy(item, false, true);
        else recordCopy(id, false);
    }
}

export async function changeCloudCopy(
    item: MediaRef,
    keep: boolean,
    automatic = false,
) {
    const { file, path } = binding(item);
    if (pending.has(item.id)) throw new Error('Busy');
    pending.add(item.id);
    try {
        const local = await cloudLocal(item);
        if (!keep) {
            if (!local) throw new Error('Missing offline copy');
            // 只删除应用内部目录中以固定长度 ID 命名的副本。
            if (automatic && !autoCopies().has(item.id)) return;
            await unlink(local);
            recordCopy(item.id, false);
            return;
        }
        if (local) throw new Error('Already downloaded');
        const { url } = await cloudSource(item, new AbortController().signal);
        await mkdir(directory());
        const partial = path + '.part';
        try {
            const result = await downloadFile({ fromUrl: url, toFile: partial })
                .promise;
            if (
                result.statusCode !== 200 ||
                result.bytesWritten !== file.size ||
                (await hash(partial, 'sha256')) !== file.sha256
            )
                throw new Error('Download verification failed');
            await moveFile(partial, path);
            recordCopy(item.id, automatic);
        } finally {
            if (await exists(partial)) await unlink(partial);
        }
    } finally {
        pending.delete(item.id);
    }
}
