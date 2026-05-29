console.log('argv:', process.argv.slice(2));

// 模拟 parseArgs
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--mark-active') {
    console.log('found --mark-active, value:', args[i + 1]);
  }
}
