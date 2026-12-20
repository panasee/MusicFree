import CryptoJS from 'crypto-js';

import NativeDrive from '@/native/specs/NativeDrive';

import { oneDrive } from './cloudDrive';
import { readDriveText, resolveDriveFile } from './oneDrive';

jest.mock('@/native/specs/NativeDrive', () => ({
    session: jest.fn(),
    signOut: jest.fn(),
}));
jest.mock('./oneDrive', () => ({
    readDriveText: jest.fn(),
    resolveDriveFile: jest.fn(),
}));

const session = jest.mocked(NativeDrive!.session);
beforeEach(() => {
    jest.resetAllMocks();
    session.mockResolvedValue({ account: 'personal', token: 'transient' });
});
it('导入快照允许显示登录，播放只能静默登录，不把令牌带入返回值', async () => {
    jest.mocked(readDriveText).mockResolvedValue('{}');
    const index = await oneDrive.readIndex(
        'musix/playlists/library.musix.json',
        100,
    );
    expect(session).toHaveBeenCalledWith(true);
    expect(index).toEqual({
        account: CryptoJS.SHA256('personal').toString(),
        text: '{}',
    });
    expect(readDriveText).toHaveBeenCalledWith(
        'musix/playlists',
        'library.musix.json',
        'transient',
        expect.anything(),
        100,
    );
    jest.mocked(resolveDriveFile).mockResolvedValue({
        id: 'track',
        size: 20,
        cTag: 'v',
        url: 'https://cdn.test/file',
    });
    const signal = new AbortController().signal;
    const file = await oneDrive.resolve(
        index.account,
        'music',
        'song.flac',
        signal,
    );
    expect(file).toEqual({
        id: 'track',
        size: 20,
        version: 'v',
        url: 'https://cdn.test/file',
    });
    expect(session).toHaveBeenLastCalledWith(false);
});
it('换账号不访问旧目录，拒绝无效的索引地址', async () => {
    await expect(oneDrive.readIndex('music/test.flac', 100)).rejects.toThrow(
        'index',
    );
    expect(session).not.toHaveBeenCalled();
    await expect(
        oneDrive.resolve(
            'another',
            'music',
            'song.flac',
            new AbortController().signal,
        ),
    ).rejects.toThrow('account');
    expect(resolveDriveFile).not.toHaveBeenCalled();
});
