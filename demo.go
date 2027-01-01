package main

import (
	"embed"
	"net/http"
	"os"
	"time"
)

//go:embed samples
var samples embed.FS

func (s *server) demoLogin(c request) error {
	if !s.demo {
		return forbidden()
	}
	return s.session(c, 1)
}

func (s *server) seed() error {
	return s.seedIn("en")
}

func (s *server) seedIn(lang string) error {
	copyForGroup := func(english, russian string) string {
		if lang == "ru" {
			return russian
		}
		return english
	}
	now := time.Now()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	for i, person := range [][2]string{{"alex", "Alex Park"}, {"mara", "Mara Chen"}, {"noah", "Noah Rivera"}, {"iris", "Iris Song"}} {
		salt := []byte(secret(16))
		_, err = tx.Exec("INSERT INTO users(id,handle,name,salt,hash,created) VALUES(?,?,?,?,?,?)", i+1, person[0], person[1], salt, hashPassword(secret(32), salt), millis())
		if err != nil {
			return err
		}
	}
	sid, err := newSpace(tx, 1, "Afterglow", copyForGroup("A group for late walks, long exposures and print nights.", "Вечерние прогулки, длинные выдержки и печать фотографий."), 0)
	if err != nil {
		return err
	}
	for _, u := range []int{2, 3, 4} {
		if _, err = tx.Exec("INSERT INTO members(space,user,joined) VALUES(?,?,?)", sid, u, millis()); err != nil {
			return err
		}
	}
	for _, name := range []string{"field-trips", "darkroom"} {
		if _, err = tx.Exec("INSERT INTO rooms(space,name,created) VALUES(?,?,?)", sid, name, millis()); err != nil {
			return err
		}
	}
	_, err = newSpace(tx, 1, "Weekend club", copyForGroup("Routes, rides and coffee stops.", "Веломаршруты и встречи за чашкой кофе."), 3)
	if err != nil {
		return err
	}
	ago := func(m int) int64 { return now.Add(-time.Duration(m) * time.Minute).UnixMilli() }
	for _, m := range []struct {
		room, user, mins int
		text             string
	}{
		{2, 4, 150, copyForGroup("There’s room for two more in my car. I’ll leave from the station.", "Выезжаю от вокзала. В машине есть ещё два места.")},
		{3, 3, 130, copyForGroup("I booked the enlarger for Thursday. Bring your negatives.", "Забронировал фотоувеличитель на четверг. Захватите негативы.")},
		{1, 2, 65, copyForGroup("The ridge trail is clear again. Shall we try for moonrise this weekend?", "Тропу на хребет снова открыли. Поснимаем восход луны на выходных?")},
		{1, 3, 56, copyForGroup("Count me in. I still have the long lens from last time.", "Я с вами. Телеобъектив с прошлой прогулки у меня.")},
		{1, 1, 44, copyForGroup("Found a few frames from last month. This was just after sunset.", "Нашёл пару кадров за прошлый месяц. Это сразу после заката.")},
	} {
		if _, err = tx.Exec("INSERT INTO messages(room,user,text,created) VALUES(?,?,?,?)", m.room, m.user, m.text, ago(m.mins)); err != nil {
			return err
		}
	}
	_, err = tx.Exec("INSERT INTO reactions(message,user,emoji) VALUES (4,2,'👍'),(4,4,'👍')")
	if err != nil {
		return err
	}
	for i, sample := range []struct {
		name            string
		who, room, mins int
	}{
		{"north-light.jpg", 4, 2, 67}, {"field-kit.md", 3, 2, 52}, {"moonrise.jpg", 1, 1, 43}} {
		sourceName := sample.name
		if lang == "ru" && sourceName == "field-kit.md" {
			sourceName = "field-kit.ru.md"
		}
		data, e := samples.ReadFile("samples/" + sourceName)
		if e != nil {
			if i != 1 {
				continue
			}
			return e
		}
		object := secret(24)
		if err = os.WriteFile(s.object(object), data, 0600); err != nil {
			return err
		}
		if _, err = newFile(tx, sid, int64(sample.who), int64(sample.room), 0, sample.name, object, http.DetectContentType(data), int64(len(data)), ago(sample.mins)); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("INSERT INTO messages(room,user,text,created) VALUES(1,4,?,?)", copyForGroup("That light! Let’s meet at the north overlook before it gets dark.", "Какой свет! Давайте встретимся на северной смотровой до темноты."), ago(35)); err != nil {
		return err
	}
	next := func(d int) int64 {
		date := now.AddDate(0, 0, d)
		return time.Date(date.Year(), date.Month(), date.Day(), 18, 30, 0, 0, date.Location()).UnixMilli()
	}
	v := eventForm{Title: copyForGroup("Moonrise walk", "Вечерняя фотопрогулка"), Location: copyForGroup("North overlook", "Северная смотровая"), Details: copyForGroup("Meet by the trail sign. Bring a tripod and a warm layer. The field kit is in Drive.", "Встречаемся у начала тропы. Возьмите штатив и тёплую куртку. Полный список вещей есть на диске."), Start: next(2), End: next(2) + 7200000}
	eid, err := newEvent(tx, sid, 2, 1, v, ago(28))
	if err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO attendance(event,user,status) VALUES(?,3,'going'),(?,4,'going')", eid, eid); err != nil {
		return err
	}
	v = eventForm{Title: copyForGroup("Print night", "Печать фотографий"), Location: copyForGroup("Studio 04", "Студия 04"), Details: copyForGroup("Bring two prints to trade.", "Принесите две фотографии на обмен."), Start: next(7), End: next(7) + 5400000}
	if _, err = newEvent(tx, sid, 3, 3, v, ago(26)); err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO reads(room,user,last) VALUES(1,1,4),(2,1,1),(3,1,2)"); err != nil {
		return err
	}
	return tx.Commit()
}
