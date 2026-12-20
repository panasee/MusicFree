import CryptoJS from 'crypto-js';

import { cloudPlatform, type CloudFile } from '@/core/player';

import type { parseSnapshot } from '@/core/playlist';
import type { MusicItem } from '@/types';

type Snapshot = Awaited<ReturnType<typeof parseSnapshot>>;

export function cloudTracks(
    data: Snapshot,
    provider: string,
    account: string,
    root: string,
) {
    if (data.version !== 2 || !data.library_id) throw new Error('musix.needV2');
    if (
        !root
            .split('/')
            .every(s => s && s !== '.' && s !== '..' && !/[\\:\0]/.test(s))
    )
        throw new Error('musix.driveFailed');
    const files = new Map<string, CloudFile>();
    const ids = new Map<string, string>();
    const paths = new Set<string>();
    for (const song of Object.values(data.songs)) {
        for (const asset of song.assets) {
            if (!asset.relative_path) continue;
            const key = asset.relative_path.toLowerCase();
            if (paths.has(key)) throw new Error('musix.duplicatePath');
            paths.add(key);
        }
    }
    function track(songId: string): MusicItem | undefined {
        const song = data.songs[songId]!;
        const choices = song.assets.filter(a => a.relative_path && a.size > 0);
        const asset =
            choices.find(a => a.format.toLowerCase() === 'flac') ?? choices[0];
        if (!asset?.relative_path) return;
        const id = CryptoJS.SHA256(
            JSON.stringify([data.library_id, songId, asset.sha256]),
        ).toString();
        ids.set(songId, id);
        files.set(id, {
            account,
            provider,
            root,
            path: asset.relative_path,
            sha256: asset.sha256,
            size: asset.size,
        });
        return {
            platform: cloudPlatform,
            id,
            title: song.title,
            artist: song.artist,
            album: song.album,
            artwork: '',
            duration: asset.duration_ms / 1000,
        };
    }
    function groups() {
        return data.playlists.map(p => ({
            id: p.id,
            name: p.name,
            tracks: p.tracks.flatMap(t => ids.get(t.song_id) ?? []),
        }));
    }
    return { track, files, groups };
}
