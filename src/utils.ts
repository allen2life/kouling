export const fmtNumber = (n: number): string => {
    if (n < 1000) return String(n);
    if (n < 1_000_000) return `${Math.floor(n / 1000)}K`;
    if (n < 1_000_000_000) {
        const m = Math.floor(n / 1_000_000);
        const k = Math.floor((n % 1_000_000) / 1000);
        return k > 0 ? `${m}M${k}K` : `${m}M`;
    }
    if (n < 1_000_000_000_000) {
        const g = Math.floor(n / 1_000_000_000);
        const m = Math.floor((n % 1_000_000_000) / 1_000_000);
        return m > 0 ? `${g}G${m}M` : `${g}G`;
    }
    return '∞';
};

export const copyTextToClipboard = async (text: string): Promise<boolean> => {
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // 降级到传统复制方式
        }
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '-9999px';
    textarea.setAttribute('readonly', '');
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try {
        ok = document.execCommand('copy');
    } catch {
        ok = false;
    } finally {
        document.body.removeChild(textarea);
    }
    return ok;
};

export const cal_expire_in=(ex:number) =>{
    if (ex<1 || ex>6)
         return 7200 //2*3600

    switch(ex){
        case 1:
            return 7200 //2*60
        case 2:
            return 14400 //4*3600 #4
        case 3:
            return 86400 //24*3600 #24*60
        case 4:
            return 259200 //3*24*3600 #24*60*3
        case 5:
            return 604800 //7*24*3600 
        case 6:
            return 2592000 //30*24*3600
    }

}

export function shortTime(time: Date | string | number): string {
    // 将输入的时间转换为Date对象
    let date: Date;
    if (typeof time === 'string') {
        date = new Date(time);
    } else if (typeof time === 'number') {
        date = new Date(time*1000);
    } else {
        date = time;
    }

    // 获取当前时间
    const now = new Date();

    // 计算时间差（以毫秒为单位）
    const diff = now.getTime() - date.getTime();

    // 定义时间单位的转换关系
    const minute = 60 * 1000; // 1分钟的毫秒数
    const hour = 60 * minute; // 1小时的毫秒数
    const day = 24 * hour; // 1天的毫秒数
    const week = 7 * day; // 1周的毫秒数
    const month = 30 * day; // 1个月的毫秒数（近似）
    const year = 365 * day; // 1年的毫秒数（近似）

    // 获取时间的年月日
    const yearNow = now.getFullYear();
    const monthNow = now.getMonth();
    const dayNow = now.getDate();
    const yearTime = date.getFullYear();
    const monthTime = date.getMonth();
    const dayTime = date.getDate();

    // 判断是过去时间还是未来时间
    if (diff >= 0) {
        // 过去时间
        if (diff < minute) {
            const seds = Math.floor(diff/1000);
            return `${seds}秒前`;
        } else if (diff < hour) {
            const minutes = Math.floor(diff / minute);
            return `${minutes}分钟前`;
        } else if (diff < day) {
            const hours = Math.floor(diff / hour);
            return `${hours}小时前`;
        } else if (yearTime === yearNow) {
            if (monthTime === monthNow) {
                if (dayTime === dayNow) {
                    return date.toLocaleTimeString(); // 当天不显示年月日
                } else {
                    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit' }); // 当月不显示年月
                }
            } else {
                return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', month: '2-digit', day: '2-digit' }); // 当年不显示年
            }
        } else {
            return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', year: 'numeric', month: '2-digit', day: '2-digit' }); // 其他情况显示完整日期时间
        }
    } else {
        // 未来时间
        const absDiff = Math.abs(diff);
        if (absDiff < minute) {
            const seds = Math.floor(absDiff/1000);
            return `${seds}秒后`;
        } else if (absDiff < hour) {
            const minutes = Math.floor(absDiff / minute);
            return `${minutes}分钟后`;
        } else if (absDiff < day) {
            const hours = Math.floor(absDiff / hour);
            return `${hours}小时后`;
        } else if (yearTime === yearNow) {
            if (monthTime === monthNow) {
                if (dayTime === dayNow) {
                    return date.toLocaleTimeString(); // 当天不显示年月日
                } else {
                    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit' }); // 当月不显示年月
                }
            } else {
                return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', month: '2-digit', day: '2-digit' }); // 当年不显示年
            }
        } else {
            return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', year: 'numeric', month: '2-digit', day: '2-digit' }); // 其他情况显示完整日期时间
        }
    }
}

const MAX_IMAGE_UPLOAD_SIZE = 5 * 1024 * 1024;
const MAX_RAW_STATIC_IMAGE_SIZE = 20 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 1920;
const IMAGE_ENCODE_QUALITY = 0.85;

const getFileExtension = (filename: string): string => {
    const idx = filename.lastIndexOf('.');
    if (idx < 0) return '';
    return filename.slice(idx + 1).trim().toLowerCase();
};

const replaceFileExtension = (filename: string, ext: string): string => {
    const trimmed = (filename || 'image').trim();
    const dotIdx = trimmed.lastIndexOf('.');
    const base = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
    return `${base || 'image'}.${ext}`;
};

const mimeToExt = (mime: string): string => {
    switch (mime.toLowerCase()) {
        case 'image/jpeg':
            return 'jpg';
        case 'image/png':
            return 'png';
        case 'image/webp':
            return 'webp';
        case 'image/gif':
            return 'gif';
        default:
            return 'jpg';
    }
};

const loadImageElement = (file: Blob): Promise<HTMLImageElement> => {
    return new Promise((resolve, reject) => {
        const objectUrl = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(objectUrl);
            if (!img.naturalWidth || !img.naturalHeight) {
                reject(new Error('图片文件无效或已损坏，无法上传'));
                return;
            }
            resolve(img);
        };
        img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            reject(new Error('图片文件无效或已损坏，无法上传'));
        };
        img.src = objectUrl;
    });
};

const hasGifHeader = async (file: Blob): Promise<boolean> => {
    if (file.size < 6) return false;
    const buffer = await file.slice(0, 6).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const sig = String.fromCharCode(
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]
    );
    return sig === 'GIF87a' || sig === 'GIF89a';
};

const renderImageToBlob = (
    img: HTMLImageElement,
    width: number,
    height: number,
    mimeType: string,
    quality?: number
): Promise<Blob> => {
    return new Promise((resolve, reject) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            reject(new Error('浏览器不支持图片压缩处理'));
            return;
        }
        // 转 JPEG 时先铺白底，防止透明区域变黑
        if (mimeType === 'image/jpeg') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
        }
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
            (blob) => {
                if (!blob) {
                    reject(new Error('图片重新编码失败，请重试'));
                    return;
                }
                resolve(blob);
            },
            mimeType,
            quality
        );
    });
};

/**
 * 上传前在浏览器端处理图片：
 * - GIF 保留动画直接上传（校验头部可解码且 ≤ 5MB）
 * - 静态图片允许先选最大 20MB 原图，经 Canvas 缩放至最长边 ≤ 1920px 并重编码以自动剥离 EXIF，再校验结果 ≤ 5MB
 */
export const prepareImageForUpload = async (file: File): Promise<File> => {
    const ext = getFileExtension(file.name);
    const mime = (file.type || '').toLowerCase();
    const isGif = ext === 'gif' || mime === 'image/gif';

    if (isGif) {
        if (file.size > MAX_IMAGE_UPLOAD_SIZE) {
            throw new Error('GIF 图片大小不能超过 5MB');
        }
        const validHeader = await hasGifHeader(file);
        if (!validHeader) {
            throw new Error('图片文件无效或已损坏，无法上传');
        }
        await loadImageElement(file);
        const normalizedName = ext === 'gif' ? file.name : replaceFileExtension(file.name, 'gif');
        if (normalizedName === file.name && file.type === 'image/gif') {
            return file;
        }
        return new File([file], normalizedName, {
            type: 'image/gif',
            lastModified: file.lastModified || Date.now(),
        });
    }

    const isAllowedStaticExt = ['png', 'jpg', 'jpeg', 'webp'].includes(ext);
    if (!isAllowedStaticExt && !mime.startsWith('image/')) {
        throw new Error('不支持的图片格式，请上传 PNG、JPG、WEBP 或 GIF 图片');
    }

    if (file.size > MAX_RAW_STATIC_IMAGE_SIZE) {
        throw new Error('原始图片不能超过 20MB');
    }

    const img = await loadImageElement(file);

    let targetWidth = img.naturalWidth;
    let targetHeight = img.naturalHeight;
    if (targetWidth > MAX_IMAGE_DIMENSION || targetHeight > MAX_IMAGE_DIMENSION) {
        const ratio = Math.min(
            MAX_IMAGE_DIMENSION / targetWidth,
            MAX_IMAGE_DIMENSION / targetHeight
        );
        targetWidth = Math.max(1, Math.round(targetWidth * ratio));
        targetHeight = Math.max(1, Math.round(targetHeight * ratio));
    }

    let targetMime: string;
    if (ext === 'jpg' || ext === 'jpeg' || mime === 'image/jpeg') {
        targetMime = 'image/jpeg';
    } else if (ext === 'webp' || mime === 'image/webp') {
        targetMime = 'image/webp';
    } else if (ext === 'png' || mime === 'image/png') {
        targetMime = 'image/png';
    } else {
        targetMime = 'image/jpeg';
    }

    let blob = await renderImageToBlob(
        img,
        targetWidth,
        targetHeight,
        targetMime,
        targetMime === 'image/png' ? undefined : IMAGE_ENCODE_QUALITY
    );

    // 若 PNG 压缩后仍超过 5MB，自动合成白底并转为 JPEG（质量 0.85）二次压缩
    if (blob.size > MAX_IMAGE_UPLOAD_SIZE && targetMime === 'image/png') {
        blob = await renderImageToBlob(
            img,
            targetWidth,
            targetHeight,
            'image/jpeg',
            IMAGE_ENCODE_QUALITY
        );
    }

    if (blob.size > MAX_IMAGE_UPLOAD_SIZE) {
        throw new Error('图片压缩后仍超过 5MB 限制，请更换更小的图片');
    }

    const actualMime = blob.type || targetMime;
    const outputExt = mimeToExt(actualMime);
    const outputName = replaceFileExtension(file.name || 'image', outputExt);

    return new File([blob], outputName, {
        type: actualMime,
        lastModified: Date.now(),
    });
};