import {
    downloadFile,
    exists,
    hash,
    moveFile,
    stat,
    unlink,
} from '@dr.pogodin/react-native-fs';

import { oneDrive } from '@/infra/cloudDrive';
import { getNetworkClass } from '@/infra/network';

import {
    cloudSource,
    cloudLocal,
    changeCloudCopy,
    rememberCloudFiles,
    syncCloudCopies,
} from './cloud';

jest.mock('@dr.pogodin/react-native-fs', () => ({
    DocumentDirectoryPath: '/internal',
    downloadFile: jest.fn(),
    exists: jest.fn(),
    hash: jest.fn(),
    mkdir: jest.fn(),
    moveFile: jest.fn(),
    stat: jest.fn(),
    unlink: jest.fn(),
}));
jest.mock('@/infra/cloudDrive', () => ({
    oneDrive: { provider: 'onedrive', resolve: jest.fn() },
}));
jest.mock('@/infra/storage', () => ({
    getOrCreateMMKV: () => mockStore,
    getObject: (store: Map<string, unknown>, id: string) => store.get(id),
    setObject: (store: Map<string, unknown>, id: string, value: unknown) =>
        store.set(id, value),
}));
jest.mock('@/infra/network', () => ({ getNetworkClass: jest.fn() }));
const mockStore = new Map();
const item = { platform: 'Musix', id: 'a'.repeat(64) };
const file = {
    provider: 'onedrive',
    account: 'user',
    root: 'music',
    path: 'test.flac',
    sha256: 'b'.repeat(64),
    size: 120,
};
const dest = '/internal/musix-offline/' + item.id;
const remote = {
    url: 'https://cdn.test/a',
    version: 'v1',
    size: 120,
    id: 'file',
};
const signal = new AbortController().signal;
beforeEach(() => {
    jest.resetAllMocks();
    mockStore.clear();
    rememberCloudFiles(new Map([[item.id, file]]));
    jest.mocked(oneDrive.resolve).mockResolvedValue(remote);
    jest.mocked(exists).mockImplementation(async path =>
        path.endsWith('.part'),
    );
    jest.mocked(downloadFile).mockReturnValue({
        jobId: 3,
        promise: Promise.resolve({
            jobId: 3,
            statusCode: 200,
            bytesWritten: 120,
        }),
    });
});
it('歌单规则去重，移动网络不下载，最后一条规则取消后只释放自动副本', async () => {
    const groups = ['1', '2'].map(id => ({ id, tracks: [item.id] }));
    const sync = (ids: string[]) => syncCloudCopies(groups, ids, jest.fn());
    jest.mocked(getNetworkClass)
        .mockResolvedValueOnce('cellular')
        .mockResolvedValue('nonCellular');
    await expect(sync(['1'])).rejects.toThrow('musix.wifi');
    expect(downloadFile).not.toHaveBeenCalled();
    jest.mocked(hash).mockResolvedValue(file.sha256);
    await sync(['1', '2']);
    expect(downloadFile).toHaveBeenCalledTimes(1);
    jest.mocked(exists).mockResolvedValue(true);
    jest.mocked(stat).mockResolvedValue({
        isFile: () => true,
        size: 120,
    } as Awaited<ReturnType<typeof stat>>);
    await sync(['2']);
    expect(unlink).not.toHaveBeenCalledWith(dest);
    await sync([]);
    expect(unlink).toHaveBeenCalledWith(dest);
    jest.mocked(unlink).mockClear();
    await sync(['1']);
    await sync([]);
    expect(unlink).not.toHaveBeenCalled();
});
it('复用同一文件的临时地址变体，隔离版本和账号，缺少版本时绕过磁盘缓存', async () => {
    const first = await cloudSource(item, signal);
    expect(first.fileVersion).toBeTruthy();
    jest.mocked(oneDrive.resolve)
        .mockResolvedValueOnce({ ...remote, url: 'https://cdn.test/b' })
        .mockResolvedValueOnce({ ...remote, version: 'v2' })
        .mockResolvedValueOnce({ ...remote, version: undefined });
    expect((await cloudSource(item, signal)).fileVersion).toBe(
        first.fileVersion,
    );
    expect((await cloudSource(item, signal)).fileVersion).not.toBe(
        first.fileVersion,
    );
    expect((await cloudSource(item, signal)).cacheByKey).toBe(false);
    rememberCloudFiles(new Map([[item.id, { ...file, account: 'other' }]]));
    expect((await cloudSource(item, signal)).fileVersion).not.toBe(
        first.fileVersion,
    );
    expect(downloadFile).not.toHaveBeenCalled();
});
it('大小改变时拒绝播放，未绑定的路径不能释放', async () => {
    jest.mocked(oneDrive.resolve).mockResolvedValue({ ...remote, size: 121 });
    await expect(cloudSource(item, signal)).rejects.toThrow('changed');
    await expect(
        changeCloudCopy({ ...item, id: '../song' }, false),
    ).rejects.toThrow('Invalid');
    expect(unlink).not.toHaveBeenCalled();
});
it('完整性验证通过后才发布副本，释放不访问网盘', async () => {
    jest.mocked(hash)
        .mockResolvedValueOnce('bad')
        .mockResolvedValueOnce(file.sha256);
    await expect(changeCloudCopy(item, true)).rejects.toThrow('verification');
    expect(moveFile).not.toHaveBeenCalled();
    expect(unlink).toHaveBeenCalledWith(dest + '.part');
    await changeCloudCopy(item, true);
    expect(moveFile).toHaveBeenCalledWith(dest + '.part', dest);
    jest.mocked(exists).mockResolvedValue(true);
    jest.mocked(stat).mockResolvedValue({
        isFile: () => true,
        size: 120,
    } as Awaited<ReturnType<typeof stat>>);
    expect(await cloudLocal(item)).toBe(dest);
    await changeCloudCopy(item, false);
    expect(unlink).toHaveBeenLastCalledWith(dest);
    expect(oneDrive.resolve).toHaveBeenCalledTimes(2);
});
