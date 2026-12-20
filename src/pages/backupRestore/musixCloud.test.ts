import { cloudTracks } from './musixCloud';

jest.mock('@/core/player', () => ({ cloudPlatform: 'Musix' }));
const asset = {
    size: 120,
    sha256: 'a'.repeat(64),
    format: 'flac',
    filename: 't.flac',
    relative_path: 'nested/t.flac',
    duration_ms: 1000,
};
const song = { artist: 'E', album: 'A', title: 'T', assets: [asset] };
const data = {
    library_id: 'lib',
    version: 2,
    sequence: 1,
    songs: { t: song },
    playlists: [
        {
            name: 'List',
            id: 'list',
            position: 0,
            tracks: [{ song_id: 't', position: 0, added_at: 1, batch_rank: 1 }],
        },
    ],
    revision: 'rev',
    format: 'musix-playlist',
    exported_at: 'time',
};
it('保留嵌套目录，换网盘不换歌曲身份，歌单仅包含需要串流的条目', () => {
    const cloud = cloudTracks(data, 'onedrive', 'account', 'music');
    expect(cloud.groups()[0]?.tracks).toEqual([]);
    const track = cloud.track('t')!;
    expect(cloud.files.get(track.id)?.path).toBe('nested/t.flac');
    expect(cloud.groups()[0]?.tracks).toEqual([track.id]);
    expect(cloudTracks(data, 'other', 'another', 'folder').track('t')).toEqual(
        track,
    );
    expect(track.url).toBeUndefined();
});
it('不以文件名猜测相对路径，拒绝歧义和非法根目录', () => {
    expect(() =>
        cloudTracks({ ...data, version: 1 }, 'drive', 'a', 'music'),
    ).toThrow('needV2');
    expect(() => cloudTracks(data, 'drive', 'a', 'music/../root')).toThrow(
        'driveFailed',
    );
    expect(() =>
        cloudTracks(
            { ...data, songs: { t: song, u: song } },
            'drive',
            'a',
            'music',
        ),
    ).toThrow('duplicatePath');
});
