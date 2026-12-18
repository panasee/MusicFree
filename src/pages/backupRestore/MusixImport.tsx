import { hash, stat } from '@dr.pogodin/react-native-fs';
import CryptoJS from 'crypto-js';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Section } from '@/components/ui/Section';
import { Text } from '@/components/ui/Text';
import { backup } from '@/core/backup';
import { localMusic } from '@/core/localMusic';
import {
    playlist,
    PlaylistMusicSortMode,
    parseSnapshot,
    previewMusix,
    applyMusix,
    musixLimit,
    musixHashCache,
    type MusixPort,
    type MusixPreview as Preview,
} from '@/core/playlist';
import { useT } from '@/i18n';
import { pickTextFile } from '@/infra/documentPicker';
import { getOrCreateMMKV } from '@/infra/storage';
import { uriToLocalPath } from '@/utils/media';

import { endBackupOp, tryBeginBackupOp } from './store';

import type { MusicItem as Item } from '@/types';

const store = {
    get: (key: string) => getOrCreateMMKV('MusixImport').getString(key),
    set: (key: string, value: string) =>
        getOrCreateMMKV('MusixImport').set(key, value),
};
const port: MusixPort<Item> = {
    backup: async () => {
        const result = await backup.exportBackupToDownloads(['musicSheets']);
        if (result.exceedsReadLimit) throw new Error('musix.noBackup');
    },
    rename: (id, title) => playlist.updateLocalPlaylist(id, { title }),
    drop: async id => {
        await playlist.removeLocalPlaylists([id]);
    },
    remove: async (id, items) => {
        await playlist.removeMusicFromLocalPlaylist(id, items);
    },
    list: async () =>
        playlist.getLocalPlaylists().filter(p => p.kind === 'user'),
    read: async id => {
        const sheet = await playlist.loadLocalPlaylist(id);
        if (!sheet || sheet.kind !== 'user')
            throw new Error('Missing playlist');
        if (sheet.sortMode !== PlaylistMusicSortMode.Manual)
            throw new ManualOrderRequired(sheet.title);
        return sheet.musicList;
    },
    create: async (title, description) => {
        const id = await playlist.createLocalPlaylist({ title, description });
        await playlist.setLocalPlaylistMusicSortMode(
            id,
            PlaylistMusicSortMode.Manual,
        );
        return id;
    },
    append: async (id, items) => {
        const result = await playlist.addMusicToLocalPlaylist(id, items);
        if (result.added !== items.length)
            throw new Error('Incomplete insertion');
    },
    order: (id, items) => playlist.reorderLocalPlaylistMusic(id, items),
};
async function prepare(
    progress: (done: number, total: number) => void,
    mirror: boolean,
    full: boolean,
) {
    const file = await pickTextFile({
        types: ['application/json'],
        maxBytes: musixLimit,
    });
    if (!file) return;
    const data = await parseSnapshot(file.text, async s =>
        CryptoJS.SHA256(s).toString(),
    );
    const cache = musixHashCache(full ? undefined : store.get('hashes'), full);
    const result = await previewMusix(
        data,
        localMusic.getMusicList(),
        port,
        (item, sizes) => {
            if (!item.url?.startsWith('file://'))
                throw new Error('Expected local file');
            const path = uriToLocalPath(item.url);
            return cache.inspect(
                path,
                sizes,
                async () => {
                    const info = await stat(path);
                    const time = info.mtime.getTime();
                    if (!info.isFile() || !Number.isFinite(time))
                        throw new Error('Expected file attributes');
                    return { size: Number(info.size), stamp: String(time) };
                },
                () => hash(path, 'sha256'),
            );
        },
        progress,
        { mirror, store },
    );
    store.set('hashes', cache.serialize());
    return result;
}
class ManualOrderRequired extends Error {}

async function commit(plan: Preview<Item>) {
    if (!tryBeginBackupOp('restoring', false)) throw new Error('Busy');
    try {
        await applyMusix(plan, port, store);
    } finally {
        endBackupOp('restoring');
    }
}
function MusixImport({ disabled }: { disabled: boolean }) {
    const t = useT();
    const [mirror, setMirror] = useState(false);
    const [full, setFull] = useState(false);
    const [plan, setPlan] = useState<Preview<Item>>();
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    function progress(done: number, total: number) {
        setMessage(t('musix.checking') + ' ' + done + ' / ' + total);
    }
    async function run(write: boolean) {
        if (busy || disabled) return;
        setBusy(true);
        setPlan(undefined);
        setMessage('');
        try {
            if (write && plan) {
                setMessage(t('musix.working'));
                await commit(plan);
                setMessage(t('musix.done'));
            } else {
                const result = await prepare(progress, mirror, full);
                setPlan(result);
                setMessage(
                    result
                        ? t(
                              result.changes.length
                                  ? 'musix.notice'
                                  : 'musix.empty',
                          )
                        : '',
                );
            }
        } catch (error) {
            if (error instanceof Error) {
                const known = (
                    [
                        'musix.stale',
                        'musix.foreign',
                        'musix.legacy',
                        'musix.noBackup',
                    ] as const
                ).find(k => k === error.message);
                if (known) {
                    setMessage(t(known));
                    return;
                }
            }

            setMessage(
                !write && error instanceof ManualOrderRequired
                    ? t('musix.manual', { name: error.message })
                    : t(write ? 'musix.interrupted' : 'musix.failed'),
            );
        } finally {
            setBusy(false);
        }
    }
    const report =
        plan &&
        [
            ...(plan.publication
                ? [
                      t('musix.edition') +
                          ' ' +
                          plan.publication.sequence +
                          ' · ' +
                          plan.publication.library.slice(0, 8),
                  ]
                : []),
            ...plan.changes.map(c =>
                [
                    t(
                        c.drop
                            ? 'musix.drop'
                            : c.id
                            ? 'musix.update'
                            : 'musix.new',
                    ),
                    (plan.mirror && c.previous && c.previous !== c.title
                        ? c.previous + ' → '
                        : '') + c.title,
                    '+' + c.additions.length + '  −' + c.removals.length,
                    plan.mirror && !c.drop ? t('musix.order') : '',
                ]
                    .filter(Boolean)
                    .join(' · '),
            ),
            ...(plan.skipped.length
                ? [t('musix.skipped'), ...plan.skipped]
                : []),
            ...(['missing', 'ambiguous', 'unreadable'] as const).flatMap(k =>
                plan[k].length
                    ? [
                          t(`musix.${k}`) + ' (' + plan[k].length + ')',
                          ...plan[k],
                      ]
                    : [],
            ),
        ].join('\n');
    return (
        <Section title={t('musix.title')}>
            <Text size="sm" color="textSecondary">
                {t('musix.hint')}
            </Text>
            <Button
                variant="outline"
                disabled={busy || disabled || !!plan}
                onPress={() => setMirror(!mirror)}
            >
                {t(mirror ? 'musix.mirror' : 'musix.append')}
            </Button>
            <Button
                variant="outline"
                disabled={busy || disabled || !!plan}
                onPress={() => setFull(!full)}
            >
                {t(full ? 'musix.full' : 'musix.fast')}
            </Button>
            <Button
                variant="outline"
                disabled={busy || disabled}
                onPress={() => run(false)}
            >
                {t('musix.choose')}
            </Button>
            {!!message && <Text>{message}</Text>}
            {!!report && <Text size="sm">{report}</Text>}
            {plan && (!!plan.changes.length || plan.link) && (
                <Button disabled={busy || disabled} onPress={() => run(true)}>
                    {t(
                        !plan.changes.length
                            ? 'musix.record'
                            : plan.mirror
                            ? 'musix.confirm'
                            : 'musix.apply',
                    )}
                </Button>
            )}
            {!!plan && (
                <Button
                    variant="ghost"
                    onPress={() => {
                        setPlan(undefined);
                        setMessage('');
                    }}
                >
                    {t('common.cancel')}
                </Button>
            )}
        </Section>
    );
}
export { MusixImport };
