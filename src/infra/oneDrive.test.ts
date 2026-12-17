import { readDriveText, resolveDriveFile } from './oneDrive';

const signal = new AbortController().signal;
const url = 'https://cdn.example.test/track?signature=test';
const item = {
    id: 'abc',
    size: 42,
    file: {},
    cTag: 'v1',
    '@microsoft.graph.downloadUrl': url,
};
const request = jest.fn();
const original = global.fetch;

beforeEach(() => {
    request.mockReset();
    global.fetch = request;
});
afterEach(() => {
    global.fetch = original;
});

it('解析歌曲只获取元数据，路径逐段编码', async () => {
    request.mockResolvedValue({ ok: true, json: async () => item });
    const result = await resolveDriveFile(
        'My Music',
        'library/歌 #1.flac',
        'test',
        signal,
    );
    expect(result).toEqual({ id: 'abc', size: 42, cTag: 'v1', url });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
        expect.stringContaining(
            'https://graph.microsoft.com/v1.0/me/drive/root:/My%20Music/library/%E6%AD%8C%20%231.flac?',
        ),
        { headers: { Authorization: 'Bearer test' }, signal },
    );
});

it('读歌单不向下载地址转发令牌', async () => {
    request
        .mockResolvedValueOnce({ ok: true, json: async () => item })
        .mockResolvedValueOnce({ ok: true, text: async () => '{}' });
    await expect(
        readDriveText('music', 'catalog.json', 'test', signal, 100),
    ).resolves.toBe('{}');
    expect(request).toHaveBeenNthCalledWith(2, url, { signal });
});

it.each(['../other', '/abs', 'a/../b', 'C:\\music', 'a//b', 'https://other'])(
    '拒绝越界路径 %s',
    async path => {
        await expect(
            resolveDriveFile('music', path, 'test', signal),
        ).rejects.toThrow('Invalid OneDrive path');
        expect(request).not.toHaveBeenCalled();
    },
);

it('拒绝过大的索引、无效直链及授权失败', async () => {
    request
        .mockResolvedValueOnce({ ok: true, json: async () => item })
        .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                ...item,
                '@microsoft.graph.downloadUrl': 'http://cdn.example.test',
            }),
        })
        .mockResolvedValueOnce({ ok: false, status: 401 });
    await expect(
        readDriveText('music', 'catalog.json', 'test', signal, 20),
    ).rejects.toThrow('too large');
    await expect(
        resolveDriveFile('music', 'song', 'test', signal),
    ).rejects.toThrow('Invalid OneDrive file');
    await expect(
        resolveDriveFile('music', 'song', 'test', signal),
    ).rejects.toThrow('401');
    expect(request).toHaveBeenCalledTimes(3);
});
