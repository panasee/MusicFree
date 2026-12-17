import { URL } from 'react-native-url-polyfill';

type DriveFile = {
    id: string;
    size: number;
    cTag?: string;
    url: string;
};

// 根目录由用户选择，索引里的路径只能是相对于该目录的未编码路径。
function encodePath(path: string): string {
    return path
        .split('/')
        .map(segment => {
            if (
                !segment ||
                segment === '.' ||
                segment === '..' ||
                /[\\:]/.test(segment)
            ) {
                throw new Error('Invalid OneDrive path');
            }
            return encodeURIComponent(segment);
        })
        .join('/');
}

/** 只向 Graph 发送访问令牌。返回的预授权地址仅用于本次读取，不能写入歌单。 */
async function resolveDriveFile(
    root: string,
    path: string,
    token: string,
    signal: AbortSignal,
): Promise<DriveFile> {
    const target = encodePath(root) + '/' + encodePath(path);
    const response = await fetch(
        'https://graph.microsoft.com/v1.0/me/drive/root:/' +
            target +
            '?$select=id,size,cTag,file,@microsoft.graph.downloadUrl',
        { headers: { Authorization: 'Bearer ' + token }, signal },
    );
    if (!response.ok) {
        throw new Error('OneDrive Graph HTTP ' + response.status);
    }
    const item = await response.json();
    const url = item?.['@microsoft.graph.downloadUrl'];
    if (
        !item?.file ||
        typeof item.id !== 'string' ||
        !item.id ||
        !Number.isSafeInteger(item.size) ||
        item.size < 0 ||
        typeof url !== 'string' ||
        !URL.canParse(url) ||
        new URL(url).protocol !== 'https:'
    ) {
        throw new Error('Invalid OneDrive file');
    }
    return {
        id: item.id,
        size: item.size,
        url,
        cTag: typeof item.cTag === 'string' ? item.cTag : undefined,
    };
}

async function readDriveText(
    root: string,
    path: string,
    token: string,
    signal: AbortSignal,
    maxBytes: number,
): Promise<string> {
    const file = await resolveDriveFile(root, path, token, signal);
    if (file.size > maxBytes) {
        throw new Error('OneDrive file too large');
    }
    const response = await fetch(file.url, { signal });
    if (!response.ok) {
        throw new Error('OneDrive download HTTP ' + response.status);
    }
    return response.text();
}

export { readDriveText, resolveDriveFile };
