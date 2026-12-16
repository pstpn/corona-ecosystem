# Публикация Corona

Запускайте команды из корня репозитория в ветке `main`. Нужны Git, GitHub CLI, Go 1.26 или новее и Node.js 24 LTS. Для выпуска всех версий понадобятся Mac с Xcode, `zip` и Python 3.10 или новее. Войдите в GitHub командой `gh auth login` и проверьте, что у вас есть права на запись в `origin`.

## Сайт и документация

Отправьте изменения в `main`. Когда пройдут [проверки](https://github.com/pstpn/corona-ecosystem/actions/workflows/checks.yml), [Pages](https://github.com/pstpn/corona-ecosystem/actions/workflows/pages.yml) соберёт сайт, справочник API и обе версии руководства из этого коммита. Если вы изменили номер версии, сайт обновится после публикации выпуска. Так все ссылки на загрузку сразу будут работать.

Для повторной публикации откройте **Actions → Pages → Run workflow** и выберите `main`. Если локальная ветка совпадает с `main` на GitHub и в ней нет незаписанных изменений, можно запустить ту же задачу из терминала.

```sh
npm run pages:deploy
```

Дождитесь завершения шага **Deploy Pages**. Проверьте номер версии на [ecorona.space](https://ecorona.space/) и откройте [руководство](https://ecorona.space/docs/index.html#ru/start).

## Выпустить новую версию

1. Измените номер версии в `main.go`, `mac/Info.plist`, `ios/project.yml` и `android/app/build.gradle.kts`. Увеличьте номера сборок приложений и обновите проект Xcode командой `xcodegen generate` в папке `ios/`.
2. Выполните `node scripts/api.mjs`. Обновите [описание выпуска](release.md), [английскую версию](../release.md) и тег в инструкциях по запуску сервера на обоих языках.
3. Отправьте коммит в `main`. Дождитесь успешного завершения **Checks**. На Mac откройте тот же коммит и убедитесь, что в рабочей папке нет изменений, не вошедших в коммит.

```sh
npm run release:draft
```

В черновик попадут шесть архивов с сервером, приложение для Mac, справка, описание API и файл `sha256sums.txt`. Проверьте описание и все десять файлов. Чтобы опубликовать выпуск, нажмите **Publish release** на GitHub или выполните команду ниже. Вместо `v0.7.0` укажите тег своего черновика.

```sh
gh release edit v0.7.0 --draft=false --latest
```

О подписи приложения для Mac читайте в [инструкции по сборке](build.md#приложение-для-mac).

## Проверить сборку без публикации

Обе команды используют последний коммит и удаляют временные папки после завершения.

```sh
npm run pages:deploy -- --dry-run
npm run release:draft -- --dry-run
```

## Домен и HTTPS

В **Settings → Pages** выберите источник **GitHub Actions**, укажите домен `ecorona.space` и включите **Enforce HTTPS**. Перед публикацией скрипт сверит домен с адресом в [site/index.html](../../site/index.html) и проверит наличие всех десяти файлов выпуска.

Для публикации из ветки требовался файл `gh-pages/CNAME`. Сейчас GitHub Actions передаёт готовый сайт напрямую в Pages. Домен хранится в [настройках Pages](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).
