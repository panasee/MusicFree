import { useEffect } from 'react';

import { appUpdate, type AppRelease } from '@/core/appUpdate';
import { useEffectLinkImport } from '@/widgets/hooks/useEffectLinkImport';
import { showAppUpdateDialog } from '@/widgets/overlays/AppUpdateDialog';

async function showAvailableUpdate(release: AppRelease): Promise<void> {
    await showAppUpdateDialog({
        release,
        onSkipVersionChange: skipped => {
            appUpdate.setVersionSkipped(release.version, skipped);
        },
    });
}

/** 非关键的一次性初始化统一入口；内部任务不向组合根暴露 */
export function DeferredInit() {
    // 音效包深链：下载 / 解析结果到了就弹提示或确认（从任何页面都能弹）
    useEffectLinkImport();
    useEffect(() => {
        appUpdate
            .checkIfDue()
            .then(result => {
                if (
                    result?.kind !== 'available' ||
                    appUpdate.isVersionSkipped(result.release.version)
                ) {
                    return undefined;
                }
                return showAvailableUpdate(result.release);
            })
            .catch(() => {
                // 自动检查与展示失败静默；不影响用户继续使用 App
            });
    }, []);

    return null;
}
