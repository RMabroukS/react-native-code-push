#!/usr/bin/env node
/*
 * Writes the CodePush server URL and deployment keys into the native config of the example app:
 *   android/app/src/main/res/values/strings.xml  (CodePushServerUrl, CodePushDeploymentKey)
 *   ios/CodePushExample/Info.plist               (CodePushServerURL, CodePushDeploymentKey)
 * Values come from example/codepush.env or the environment. Rebuild the app afterwards.
 */
import fs from 'node:fs';
import path from 'node:path';
import { escapeXml, exampleDir, loadEnv } from './env.mjs';

const env = loadEnv();
const serverUrl = env.CODEPUSH_SERVER_URL;
if (!serverUrl) {
  console.error('CODEPUSH_SERVER_URL is not set (example/codepush.env).');
  process.exit(1);
}

function setXmlString(xml, name, value) {
  const re = new RegExp(`(<string[^>]*name="${name}"[^>]*>)([^<]*)(</string>)`);
  if (re.test(xml)) return xml.replace(re, `$1${escapeXml(value)}$3`);
  return xml.replace('</resources>', `    <string moduleConfig="true" name="${name}">${escapeXml(value)}</string>\n</resources>`);
}

function setPlistString(plist, key, value) {
  const re = new RegExp(`(<key>${key}</key>\\s*<string>)([^<]*)(</string>)`);
  if (re.test(plist)) return plist.replace(re, `$1${escapeXml(value)}$3`);
  return plist.replace(/<dict>/, `<dict>\n\t<key>${key}</key>\n\t<string>${escapeXml(value)}</string>`);
}

const stringsPath = path.join(exampleDir, 'android/app/src/main/res/values/strings.xml');
let strings = fs.readFileSync(stringsPath, 'utf8');
strings = setXmlString(strings, 'CodePushServerUrl', env.CODEPUSH_DEVICE_SERVER_URL_ANDROID || serverUrl);
if (env.CODEPUSH_ANDROID_DEPLOYMENT_KEY) strings = setXmlString(strings, 'CodePushDeploymentKey', env.CODEPUSH_ANDROID_DEPLOYMENT_KEY);
fs.writeFileSync(stringsPath, strings);
console.log(`Android: ${path.relative(exampleDir, stringsPath)} updated`);

const plistPath = path.join(exampleDir, 'ios/CodePushExample/Info.plist');
let plist = fs.readFileSync(plistPath, 'utf8');
plist = setPlistString(plist, 'CodePushServerURL', env.CODEPUSH_DEVICE_SERVER_URL_IOS || serverUrl);
if (env.CODEPUSH_IOS_DEPLOYMENT_KEY) plist = setPlistString(plist, 'CodePushDeploymentKey', env.CODEPUSH_IOS_DEPLOYMENT_KEY);
fs.writeFileSync(plistPath, plist);
console.log(`iOS: ${path.relative(exampleDir, plistPath)} updated`);
