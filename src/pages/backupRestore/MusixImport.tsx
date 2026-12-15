import { hash, stat } from '@dr.pogodin/react-native-fs';
import CryptoJS from 'crypto-js';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Section } from '@/components/ui/Section';
import { Text } from '@/components/ui/Text';
import { localMusic } from '@/core/localMusic';
import {
    playlist,
    PlaylistMusicSortMode,
    parseSnapshot,
    previewMusix,
    applyMusix,
    musixLimit,
    type MusixPort,
    type MusixPreview as Preview,
} from '@/core/playlist';
import { useT } from '@/i18n';
import { pickTextFile } from '@/infra/documentPicker';
import { uriToLocalPath } from '@/utils/media';

import { endBackupOp, tryBeginBackupOp } from './store';

import type { MusicItem as Item } from '@/types';

const port: MusixPort<Item> = {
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
async function inspect(item: Item, sizes: ReadonlySet<number>) {
    if (!item.url?.startsWith('file://'))
        throw new Error('Expected local file');
    const path = uriToLocalPath(item.url);
    if (!sizes.has(Number((await stat(path)).size))) return;
    return hash(path, 'sha256');
}
async function prepare(progress: (done: number, total: number) => void) {
    const file = await pickTextFile({
        types: ['application/json'],
        maxBytes: musixLimit,
    });
    if (!file) return;
    const data = await parseSnapshot(file.text, async s =>
        CryptoJS.SHA256(s).toString(),
    );
    return previewMusix(
        data,
        localMusic.getMusicList(),
        port,
        inspect,
        progress,
    );
}
class ManualOrderRequired extends Error {}

async function commit(plan: Preview<Item>) {
    if (!tryBeginBackupOp('restoring', false)) throw new Error('Busy');
    try {
        await applyMusix(plan, port);
    } finally {
        endBackupOp('restoring');
    }
}
function MusixImport({ disabled }: { disabled: boolean }) {
    const t = useT();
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
                const result = await prepare(progress);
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
            ...plan.changes.map(
                c =>
                    t(c.id ? 'musix.update' : 'musix.new') +
                    ' · ' +
                    c.title +
                    '  +' +
                    c.additions.length,
            ),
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
                disabled={busy || disabled}
                onPress={() => run(false)}
            >
                {t('musix.choose')}
            </Button>
            {!!message && <Text>{message}</Text>}
            {!!report && <Text size="sm">{report}</Text>}
            {!!plan?.changes.length && (
                <Button disabled={busy || disabled} onPress={() => run(true)}>
                    {t('musix.apply')}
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
