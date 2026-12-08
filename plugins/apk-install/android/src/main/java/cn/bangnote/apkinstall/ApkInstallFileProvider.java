package cn.bangnote.apkinstall;

import androidx.core.content.FileProvider;

/** 单独的 FileProvider，避免和壳里已有的 provider 合并冲突。 */
public class ApkInstallFileProvider extends FileProvider {
}
