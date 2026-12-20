import { hash, stat } from '@dr.pogodin/react-native-fs';
import CryptoJS from 'crypto-js';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { PanelCheckRow } from '@/components/ui/PanelCheckRow';
import { Section } from '@/components/ui/Section';
import { Text } from '@/components/ui/Text';
import { backup } from '@/core/backup';
import { localMusic } from '@/core/localMusic';
import {
    rememberCloudFiles,
    offlinePlaylists,
    syncCloudCopies,
    type CloudFile,
} from '@/core/player';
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
import { oneDrive } from '@/infra/cloudDrive';
import { os } from '@/infra/device';
import { pickTextFile } from '@/infra/documentPicker';
import { getOrCreateMMKV } from '@/infra/storage';
import { uriToLocalPath } from '@/utils/media';

import { cloudTracks } from './musixCloud';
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
type Plan = Preview<Item> & {
    files?: Map<string, CloudFile>;
    groups?: { id: string; name: string; tracks: string[] }[];
};
async function prepare(
    progress: (done: number, total: number) => void,
    mirror: boolean,
    full: boolean,
    drive?: { root: string; index: string },
): Promise<Plan | undefined> {
    const remote = drive && (await oneDrive.readIndex(drive.index, musixLimit));
    const file =
        remote ??
        (await pickTextFile({
            types: ['application/json'],
            maxBytes: musixLimit,
        }));
    if (!file) return;
    const data = await parseSnapshot(file.text, async s =>
        CryptoJS.SHA256(s).toString(),
    );
    const cloud =
        drive &&
        remote &&
        cloudTracks(data, oneDrive.provider, remote.account, drive.root);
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
        cloud?.track,
    );
    store.set('hashes', cache.serialize());
    return { ...result, files: cloud?.files, groups: cloud?.groups() };
}
class ManualOrderRequired extends Error {}

async function commit(plan: Plan) {
    if (!tryBeginBackupOp('restoring', false)) throw new Error('Busy');
    try {
        await applyMusix(plan, port, store);
        if (plan.files) rememberCloudFiles(plan.files);
    } finally {
        endBackupOp('restoring');
    }
}
function MusixImport({ disabled }: { disabled: boolean }) {
    const t = useT();
    const [mirror, setMirror] = useState(false);
    const [full, setFull] = useState(false);
    const [plan, setPlan] = useState<Plan>();
    const [selected, setSelected] = useState<string[]>([]);
    const [root, setRoot] = useState(
        () => store.get('root') ?? 'musix/library',
    );
    const [index, setIndex] = useState(
        () => store.get('index') ?? 'musix/playlists/library.musix.json',
    );
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    function progress(done: number, total: number) {
        setMessage(t('musix.checking') + ' ' + done + ' / ' + total);
    }
    async function run(write: boolean, drive = false) {
        if (busy || disabled) return;
        setBusy(true);
        setPlan(undefined);
        setMessage('');
        try {
            if (write && plan) {
                setMessage(t('musix.working'));
                await commit(plan);
                if (plan.files) {
                    store.set('root', root.trim());
                    store.set('index', index.trim());
                }
                if (plan.groups) {
                    try {
                        await syncCloudCopies(
                            plan.groups,
                            selected,
                            (n, total) =>
                                setMessage(
                                    t('musix.syncing') +
                                        ' ' +
                                        n +
                                        ' / ' +
                                        total,
                                ),
                        );
                    } catch (error) {
                        setMessage(
                            t(
                                error instanceof Error &&
                                    error.message === 'musix.wifi'
                                    ? 'musix.wifi'
                                    : 'musix.syncFailed',
                            ),
                        );
                        return;
                    }
                }
                setMessage(t('musix.done'));
            } else {
                if (drive) setMessage(t('musix.connecting'));
                const result = await prepare(
                    progress,
                    mirror,
                    full,
                    drive
                        ? { root: root.trim(), index: index.trim() }
                        : undefined,
                );
                if (result?.groups) setSelected(offlinePlaylists());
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
                        'musix.needV2',
                        'musix.duplicatePath',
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
                    : t(
                          write
                              ? 'musix.interrupted'
                              : drive
                              ? 'musix.driveFailed'
                              : 'musix.failed',
                      ),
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
            {os === 'android' && !plan && (
                <>
                    <Text size="sm">{t('musix.driveHint')}</Text>
                    <Text size="sm">{t('musix.index')}</Text>
                    <Input
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={index}
                        onChangeText={setIndex}
                        disabled={busy || disabled}
                    />
                    <Text size="sm">{t('musix.root')}</Text>
                    <Input
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={root}
                        onChangeText={setRoot}
                        disabled={busy || disabled}
                    />
                    <Button
                        disabled={
                            busy || disabled || !index.trim() || !root.trim()
                        }
                        onPress={() => run(false, true)}
                    >
                        {t('musix.connect')}
                    </Button>
                    <Button
                        variant="ghost"
                        disabled={busy || disabled}
                        onPress={async () => {
                            setBusy(true);
                            try {
                                await oneDrive.signOut();
                                setMessage(t('musix.signedOut'));
                            } catch {
                                setMessage(t('feedback.operationFailed'));
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        {t('musix.signOut')}
                    </Button>
                </>
            )}
            {!!message && <Text>{message}</Text>}
            {!!report && <Text size="sm">{report}</Text>}
            {plan?.files && (
                <Text>
                    {t('musix.mapped')} {plan.files.size}
                </Text>
            )}
            {plan?.groups && (
                <>
                    <Text size="sm">{t('musix.rules')}</Text>
                    {plan.groups.map(g => (
                        <PanelCheckRow
                            key={g.id}
                            label={g.name + ' (' + g.tracks.length + ')'}
                            checked={selected.includes(g.id)}
                            onPress={() =>
                                setSelected(prev =>
                                    prev.includes(g.id)
                                        ? prev.filter(id => id !== g.id)
                                        : [...prev, g.id],
                                )
                            }
                        />
                    ))}
                </>
            )}
            {plan && (!!plan.changes.length || plan.link || !!plan.groups) && (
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
