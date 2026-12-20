import { useEffect, useState } from 'react';

import { showToast } from '@/components/overlay';
import { PanelRow } from '@/components/ui/PanelRow';
import { changeCloudCopy, cloudLocal } from '@/core/player';
import { useT } from '@/i18n';

import type { MusicItem } from '@/types';

export function CloudCopyRows({
    item,
    hasLocalFile,
}: {
    item: MusicItem;
    hasLocalFile: boolean;
}) {
    const t = useT();
    const [saved, setSaved] = useState<boolean>();
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        let active = true;
        setSaved(undefined);
        cloudLocal(item).then(
            path => {
                if (active) setSaved(!!path);
            },
            () => {
                if (active) showToast(t('musix.copyFailed'), { type: 'error' });
            },
        );
        return () => {
            active = false;
        };
    }, [item, t]);
    async function change(keep: boolean) {
        setBusy(true);
        try {
            await changeCloudCopy(item, keep);
            setSaved(keep);
            showToast(t(keep ? 'musix.saved' : 'musix.released'), {
                type: 'success',
            });
        } catch {
            showToast(t('musix.copyFailed'), { type: 'error' });
        } finally {
            setBusy(false);
        }
    }
    const canDownload = !busy && !hasLocalFile && saved === false;
    const canRelease = !busy && saved === true;
    return (
        <>
            <PanelRow
                icon="cloud-download"
                label={t('musix.download')}
                disabled={!canDownload}
                onPress={canDownload ? () => change(true) : undefined}
            />
            <PanelRow
                icon="trash-2"
                label={t('musix.release')}
                disabled={!canRelease}
                onPress={canRelease ? () => change(false) : undefined}
            />
        </>
    );
}
