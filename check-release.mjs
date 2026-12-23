import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'

const forbidden = /(?:^|\/)(?:[^/]*\.env(?:$|[.~_-])|Sprint\d+-(?:security-)?review(?:\/|$)|\.npmrc$|credentials\.json$|service-account[^/]*\.json$|(?:customer[s]?|users?)[-_]export[^/]*|(?:coverage|playwright-report|test-results|dump|mongo-dump)\/)|\.(?:key|pem|p12|pfx|sql|dump|sqlite|bak|zip|tgz|tar|gz|7z|har|webm|log)$/i
const credential = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql):\/\/[^/\s]+:[^/\s]+@|(?:ghp_|sk_live_|github_pat_)[A-Za-z0-9_]{24,}|(?:jwt_secret|razorpay_key_secret|client_secret|webhook_secret|admin_password)\s*[:=]\s*["'](?!\$\{)[^"'\s]{8,}["']/i
function check(path, data, output = false) {
  if (forbidden.test(path.replaceAll('\\', '/')) || (output && /\.map$/i.test(path))) throw Error('Forbidden release path')
  if (data.includes(0)) return
  const text = data.toString()
  if (credential.test(text)) throw Error('Possible credential in release')
  if (output) {
    for (const [name, value] of Object.entries(process.env)) {
      if (/^(?:RELEASE_PRIVATE_CANARY|JWT_SECRET|RAZORPAY_KEY_SECRET|MONGODB_URI|SMTP_PASSWORD|ADMIN_PASSWORD|WEBHOOK_SECRET)$/i.test(name) && value?.length >= 12 && text.includes(value)) throw Error('Private configuration in output')
    }
  }
}

function walk(dir, output) {
  for (const entry of readdirSync(dir, {withFileTypes:true})) {
    if (!output && ['node_modules','.git','dist'].includes(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink()) throw Error('Unexpected symlink')
    if (entry.isDirectory()) walk(path, output)
    else check(path, readFileSync(path), output)
  }
}
if (existsSync('.git')) {
  const paths = execFileSync('git', ['ls-files','-z'], {encoding:'utf8'}).split('\0').filter(Boolean)
  for (const path of paths) {
    if (lstatSync(path).isSymbolicLink()) throw Error('Unexpected symlink')
    check(path, readFileSync(path))
  }
  const staged = execFileSync('git',['diff','--cached','--name-only','--diff-filter=ACMR','-z'],{encoding:'utf8'})
  for (const path of staged.split('\0').filter(Boolean)) check(path, execFileSync('git',['show',':'+path],{maxBuffer:64*1024*1024}))
} else walk('.', false)
for (const dir of process.argv.slice(2)) walk(dir, true)
console.log('Release file checks passed')
