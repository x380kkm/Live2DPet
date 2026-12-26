'use strict';

// The texts of the command line. It is copied to the user's folder and runs there without the rest of the program,
// so it cannot use i18n/locales.js.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const texts = {
    zh: {
        usage: '{0}. 请运行 alice help 查看用法',
        form: '用法为 alice {0}',
        unknown: '未知的命令',
        unknownPart: '未知命令或缺少子命令',
        noCommand: '缺少命令',
        badOption: '未知选项、缺少参数或选项值类型不符',
        optionTwice: '不能重复指定 --{0}',
        optionEmpty: '--{0} 需要非空值',
        notTaken: '{0} 不接受 --{1}',
        outOnly: '--out 仅用于 game_frame 和 look',
        notPositive: '{0} 必须是正数',
        rules: 'rules 只接受 default, own 或 off',
        live2d: 'live2d 只接受 accept',
        language: 'language 只接受 {0}',
        look: 'look 需要 --wait, 它一直等到用户说话',
        mic: '未知的麦克风操作',
        share: '请提供游戏描述或 --image',
        label: '绑定数据需要 --label',
        goal: '导入 Skill 需要 --goal',
        fieldTwice: '--field 与 --fields 只能选用一种',
        fieldEmpty: '--fields 不接受空字段',
        revision: 'REVISION 必须是浮窗返回的正整数版本号',
        'help.service': '命令只连接当前已运行的 AliceVTB, 不自动启动游戏或模型.',
        'help.json': 'JSON 参数可直接传入, 用 - 读取标准输入, 或用 @FILE 读取 UTF-8 文件. 裸路径以当前目录为准.',
        'help.output': '成功时 stdout 为一条 JSON. 失败时 stderr 为 {code,message}, 退出码非零.',
        badPath: '需要有效的本机路径',
        inputLong: '单次输入不能超过 256 KiB',
        needsPipe: '请通过管道传入标准输入',
        noFile: '无法读取指定的输入文件',
        notFile: '输入路径必须是普通文件',
        notRead: '读取输入失败',
        notUtf8: '输入必须为 UTF-8 文本',
        notJson: '无法解析 JSON, 可用 - 从标准输入读取或使用 @文件名',
        needsArray: '需要 JSON 数组',
        needsObject: '需要 JSON 对象',
        toolFailed: 'MCP 工具调用失败',
        noPicture: '服务未返回 PNG 或 JPEG 游戏画面',
        badPicture: '图像编码或格式无效',
        pictureOut: '图片需要用 --out 保存到文件',
        outExists: '输出文件已存在, 请指定新文件名',
        outFailed: '无法写入游戏画面, 请检查输出目录与权限',
        outHidden: '无法检查游戏画面的输出位置',
        missingClient: '请将 alice-client.cjs 和 alice.cjs 放在同一目录',
        badResult: 'MCP 返回值无效',
        failed: '命令执行失败',
        homePath: '请使用 AliceVTB 数据目录的绝对路径',
        offline: '请先启动 AliceVTB 服务并核对数据目录',
        ended: 'AliceVTB 服务进程已结束',
        badRecord: '本机服务连接记录无效, 请重新启动 AliceVTB 服务',
        notEncoded: '请求参数必须能编码为 JSON',
        requestLong: '请求不能超过 256 KiB',
        replyNoJson: '本机服务未返回 JSON',
        replyLong: '本机服务响应超过 24 MiB',
        replyBroken: '本机服务响应格式无效',
        replyOther: '本机服务响应与请求不匹配',
        http: '本机服务返回 HTTP {0}',
        cancelled: '请求已取消',
        timeout: '请求超时, 请先检查操作结果',
        unconfirmed: '未收到本机服务确认, 请先检查服务和操作结果'
    },
    en: {
        usage: '{0}. Run alice help to see how it works',
        form: 'Write it as alice {0}',
        unknown: 'There is no such command',
        unknownPart: 'There is no such command, or its second word is missing',
        noCommand: 'The command is missing',
        badOption: 'An option is unknown, lacks its value or has a wrong one',
        optionTwice: '--{0} is given twice',
        optionEmpty: '--{0} needs a value',
        notTaken: '{0} does not take --{1}',
        outOnly: '--out only goes with game_frame and look',
        notPositive: '{0} must be a positive number',
        rules: 'rules takes default, own or off',
        live2d: 'live2d takes nothing but accept',
        language: 'language takes one of {0}',
        look: 'look needs --wait. It waits until the user speaks',
        mic: 'Unknown action for the microphone',
        share: 'Describe the game, or add --image',
        label: 'Binding data needs --label',
        goal: 'Importing a skill needs --goal',
        fieldTwice: 'Use either --field or --fields',
        fieldEmpty: '--fields contains an empty name',
        revision: 'REVISION is the positive number that came with the panel',
        'help.service': 'Commands talk to the AliceVTB that is running. They never start a game or a model.',
        'help.json': 'Write JSON directly, read it from the standard input with -, or from a UTF-8 file with @FILE. Paths start in the current folder.',
        'help.output': 'Success prints one line of JSON to stdout. Failure prints {code,message} to stderr and ends with a code other than zero.',
        badPath: 'A valid path is needed',
        inputLong: 'Input can have 256 KiB at most',
        needsPipe: 'Pass the standard input through a pipe',
        noFile: 'The input file cannot be read',
        notFile: 'The input must be an ordinary file',
        notRead: 'The input could not be read',
        notUtf8: 'The input must be UTF-8 text',
        notJson: 'This is not valid JSON. It can also come from the standard input with -, or from a file with @NAME',
        needsArray: 'A JSON array is needed',
        needsObject: 'A JSON object is needed',
        toolFailed: 'The MCP tool failed',
        noPicture: 'The service returned no PNG or JPEG picture',
        badPicture: 'The picture is not valid',
        pictureOut: 'Save the picture to a file with --out',
        outExists: 'The output file exists already. Choose a new name',
        outFailed: 'The picture cannot be written. Check the folder and its permissions',
        outHidden: 'The place for the picture cannot be checked',
        missingClient: 'Keep alice-client.cjs in the same folder as alice.cjs',
        badResult: 'The reply of MCP is not valid',
        failed: 'The command failed',
        homePath: 'The data folder of AliceVTB must be an absolute path',
        offline: 'Start AliceVTB first, and check the data folder',
        ended: 'AliceVTB is no longer running',
        badRecord: 'The record of the connection is not valid. Start AliceVTB again',
        notEncoded: 'The arguments cannot be written as JSON',
        requestLong: 'A request can have 256 KiB at most',
        replyNoJson: 'The service did not return JSON',
        replyLong: 'The reply has more than 24 MiB',
        replyBroken: 'The reply of the service is not valid',
        replyOther: 'The reply does not belong to the request',
        http: 'The service returned HTTP {0}',
        cancelled: 'The request was cancelled',
        timeout: 'The request took too long. Check first what happened',
        unconfirmed: 'The service did not confirm this. Check first what happened'
    },
    ja: {
        usage: '{0}。使い方は alice help で確認できます',
        form: '書き方は alice {0} です',
        unknown: 'そのようなコマンドはありません',
        unknownPart: 'そのようなコマンドはないか、サブコマンドが足りません',
        noCommand: 'コマンドがありません',
        badOption: 'オプションが違うか、値がないか、値の種類が違います',
        optionTwice: '--{0} が二回あります',
        optionEmpty: '--{0} には値が必要です',
        notTaken: '{0} に --{1} は使えません',
        outOnly: '--out を使えるのは game_frame と look だけです',
        notPositive: '{0} は正の数にしてください',
        rules: 'rules に使えるのは default, own, off です',
        live2d: 'live2d に使えるのは accept だけです',
        language: 'language に使えるのは {0} です',
        look: 'look には --wait が必要です。ユーザーが話すまで待ちます',
        mic: '不明なマイク操作です',
        share: 'ゲームの説明か --image が必要です',
        label: 'データの登録には --label が必要です',
        goal: 'Skill の読み込みには --goal が必要です',
        fieldTwice: '--field と --fields は一緒に使えません',
        fieldEmpty: '--fields に空の名前があります',
        revision: 'REVISION にはパネルが返した正の整数を書いてください',
        'help.service': 'コマンドは起動中の AliceVTB に接続します。ゲームやモデルは起動しません。',
        'help.json': 'JSON はそのまま書くか、- で標準入力から、@FILE で UTF-8 のファイルから読みます。相対パスは現在のフォルダーが基準です。',
        'help.output': '成功すると stdout に JSON を一行出します。失敗すると stderr に {code,message} を出し、0 以外の終了コードで終わります。',
        badPath: '正しいパスが必要です',
        inputLong: '入力は 256 KiB までです',
        needsPipe: '標準入力はパイプで渡してください',
        noFile: '入力ファイルを読めません',
        notFile: '入力には普通のファイルを指定してください',
        notRead: '入力を読み取れませんでした',
        notUtf8: '入力は UTF-8 のテキストにしてください',
        notJson: 'JSON として読めません。- で標準入力から、@ファイル名 でファイルからも渡せます',
        needsArray: 'JSON の配列が必要です',
        needsObject: 'JSON のオブジェクトが必要です',
        toolFailed: 'MCP ツールの呼び出しに失敗しました',
        noPicture: 'PNG か JPEG の画像が返りませんでした',
        badPicture: '画像の形式が正しくありません',
        pictureOut: '画像を受け取るには --out でファイルに保存してください',
        outExists: '出力ファイルはもうあります。別の名前にしてください',
        outFailed: '画像を書き込めません。フォルダーと権限を確認してください',
        outHidden: '画像の保存先を確認できません',
        missingClient: 'alice-client.cjs と alice.cjs を同じフォルダーに置いてください',
        badResult: 'MCP の応答が正しくありません',
        failed: 'コマンドが失敗しました',
        homePath: 'AliceVTB のデータフォルダーは絶対パスで指定してください',
        offline: '先に AliceVTB を起動し、データフォルダーを確認してください',
        ended: 'AliceVTB はもう動いていません',
        badRecord: '接続情報が正しくありません。AliceVTB を起動し直してください',
        notEncoded: '引数を JSON にできません',
        requestLong: 'リクエストは 256 KiB までです',
        replyNoJson: 'サービスが JSON を返しませんでした',
        replyLong: '応答が 24 MiB を超えています',
        replyBroken: 'サービスの応答の形式が正しくありません',
        replyOther: '応答がリクエストと合いません',
        http: 'サービスが HTTP {0} を返しました',
        cancelled: 'リクエストを取り消しました',
        timeout: 'リクエストがタイムアウトしました。やり直す前に、実行されたかどうかを確認してください',
        unconfirmed: 'サービスから応答がありませんでした。やり直す前に、実行されたかどうかを確認してください'
    }
};

let home, language;

// The language is looked up when there is something to say, because most commands only print JSON.
function speakFor(directory) {
    home = directory;
    language = undefined;
}

// The language that Windows shows its own windows in: the one the user chose, or else the one it was installed with.
function displayLanguage(registry) {
    return /^\s+PreferredUILanguages\s+\S+\s+([\w-]+)/mu.exec(registry)?.[1] ?? /^\s+MachinePreferredUILanguages\s+\S+\s+([\w-]+)/mu.exec(registry)?.[1];
}

// Node only knows how dates and numbers are written, which can be another language. Electron has `app.getLocale()`.
function systemLanguage() {
    const { stdout } = process.platform === 'win32' ? spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'),
        ['query', 'HKCU\\Control Panel\\Desktop', '/s', '/v', '/f', 'PreferredUILanguages'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }) : {};
    return displayLanguage(stdout ?? '') ?? Intl.DateTimeFormat().resolvedOptions().locale;
}

function chosen() {
    let settings;
    try { settings = JSON.parse(fs.readFileSync(path.join(home, 'preferences.json'), 'utf8')); }
    catch { /* The program was never started. */ }
    // Settings from before there was a choice belong to somebody who saw everything in Chinese.
    const wanted = settings ? settings.uiLanguage ?? 'zh' : systemLanguage().split('-')[0];
    return Object.hasOwn(texts, wanted) ? wanted : 'en';
}

function t(key, ...values) {
    language ??= chosen();
    return texts[language][key].replace(/\{(\d)\}/gu, (_hole, index) => values[index]);
}

module.exports = { t, speakFor, languages: Object.keys(texts), texts, displayLanguage, systemLanguage };
