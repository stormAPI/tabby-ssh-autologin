"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.logPath = logPath;
exports.rotateLog = rotateLog;
exports.log = log;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
/**
 * 插件诊断日志。
 * Tabby 渲染进程的 console 不会写进 log.txt，出问题时只能靠独立文件。
 *
 * 文件：%APPDATA%\tabby\ssh-autologin.log
 */
const MAX_SIZE = 512 * 1024;
function tabbyDir() {
    const roaming = process.env.APPDATA
        ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming');
    return path.join(roaming, 'tabby');
}
function logPath() {
    return path.join(tabbyDir(), 'ssh-autologin.log');
}
/** 启动时调用一次，避免日志无限增长 */
function rotateLog() {
    try {
        const file = logPath();
        if (fs.existsSync(file) && fs.statSync(file).size > MAX_SIZE) {
            fs.renameSync(file, file + '.1');
        }
    }
    catch {
        // 纯诊断，失败忽略
    }
}
function log(tag, payload) {
    try {
        let body = '';
        if (payload !== undefined) {
            body = typeof payload === 'string' ? payload : JSON.stringify(payload);
        }
        fs.appendFileSync(logPath(), `${new Date().toISOString()} [${tag}] ${body}\n`);
    }
    catch {
        // 纯诊断，失败忽略
    }
}
