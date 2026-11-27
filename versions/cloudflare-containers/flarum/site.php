<?php

/*
 * This file is part of Flarum Serverless (based on Flarum, MIT License).
 *
 * For detailed copyright and license information, please view the
 * LICENSE file that was distributed with this source code.
 */

require __DIR__.'/vendor/autoload.php';

return FlarumServerless\ServerlessSite::fromEnvironment(__DIR__);
