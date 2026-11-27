#!/usr/bin/env php
<?php

/*
 * Build-time precompiler for Flarum Serverless (Pure Workers php-wasm edition).
 *
 * Pre-compiles Flarum JS, CSS/LESS, FontAwesome fonts, and Blade templates at build time
 * so the 128 MB V8 Worker isolate never has to compile LESS dynamically at runtime.
 */

declare(strict_types=1);

$projectDir = dirname(__DIR__);
$flarumDir = $projectDir.'/flarum';
$distAssetsDir = $projectDir.'/dist-assets/assets';

if (! is_dir($distAssetsDir)) {
    mkdir($distAssetsDir, 0775, true);
}

$copyTree = static function (string $src, string $dst): int {
    if (! is_dir($src)) {
        return 0;
    }
    $count = 0;
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($src, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::SELF_FIRST
    );
    foreach ($it as $item) {
        $rel = substr($item->getPathname(), strlen($src) + 1);
        $target = $dst.'/'.$rel;
        if ($item->isDir()) {
            if (! is_dir($target)) {
                mkdir($target, 0775, true);
            }
        } elseif (! str_starts_with($item->getFilename(), '.')) {
            if (! is_dir(dirname($target))) {
                mkdir(dirname($target), 0775, true);
            }
            copy($item->getPathname(), $target);
            $count++;
        }
    }

    return $count;
};

// 1. Copy FontAwesome webfonts into Workers Static Assets (`dist-assets/assets/fonts`)
$fontCount = $copyTree(
    $flarumDir.'/vendor/flarum/font-awesome/webfonts',
    $distAssetsDir.'/fonts'
);
echo "[precompile] Copied {$fontCount} FontAwesome font files into dist-assets/assets/fonts\n";

// 2. Copy prebuilt JS/CSS assets from flarum/public/assets if already compiled
$publicAssetCount = $copyTree($flarumDir.'/public/assets', $distAssetsDir);
echo "[precompile] Copied {$publicAssetCount} public asset files into dist-assets/assets\n";

// 3. If pdo_sqlite is available in the build environment, boot a temporary local SQLite
//    Flarum instance to compile forum.js, admin.js, forum.css, admin.css, and Blade views!
if (! extension_loaded('pdo_sqlite') || ! file_exists($flarumDir.'/vendor/autoload.php')) {
    echo "[precompile] Note: pdo_sqlite or vendor/autoload.php not detected in build shell; skipping live LESS precompilation.\n";
    echo "[precompile] Tip: Run with PHP 8.3+ and pdo_sqlite enabled to precompile CSS/JS bundles at build time.\n";
    exit(0);
}

require $flarumDir.'/vendor/autoload.php';

$tmpDb = sys_get_temp_dir().'/flarum-precompile-'.bin2hex(random_bytes(4)).'.sqlite';
putenv('CF_BINDINGS_MODE=local');
putenv('FLARUM_DB_DRIVER=sqlite');
putenv('FLARUM_DB_PATH='.$tmpDb);
putenv('FLARUM_URL=http://localhost');

try {
    $client = new FlarumServerless\Bridge\CloudflareBindingsClient('local');
    $installer = new FlarumServerless\Setup\ServerlessInstaller($flarumDir, $client);
    $installer->install('Precompile', 'builder', 'builder@localhost', 'PrecompilePass123!', 'http://localhost');

    /** @var Flarum\Foundation\SiteInterface $site */
    $site = require $flarumDir.'/site.php';
    $app = $site->bootApp();
    $container = $app->getContainer();

    /** @var Flarum\Frontend\AssetManager $assetManager */
    $assetManager = $container->make('flarum.assets');
    foreach (['forum', 'admin'] as $frontend) {
        $assets = $assetManager->get($frontend);
        if ($assets !== null) {
            $assets->makeCss()->commit();
            $assets->makeJs()->commit();
            $assets->makeLocaleJs('en')->commit();
            $assets->makeLocaleCss('en')->commit();
            echo "[precompile] Compiled {$frontend} CSS/JS/Locale bundles.\n";
        }
    }

    $copied = $copyTree($flarumDir.'/public/assets', $distAssetsDir);
    echo "[precompile] Exported {$copied} compiled static assets to dist-assets/assets.\n";
} catch (Throwable $e) {
    fwrite(STDERR, "[precompile] Warning: live asset precompilation skipped: {$e->getMessage()}\n");
} finally {
    @unlink($tmpDb);
}
